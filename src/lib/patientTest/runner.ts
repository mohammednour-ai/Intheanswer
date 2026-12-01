import { db } from "../db";
import { recordCost, type CostInput } from "../jobs/queue";
import { putFile as storePutFile } from "../storage";
import { chromiumBrowser, type BrowserFactory, type BrowserSession, type NavResult } from "./browser";
import { patientBrain, type PatientBrain, type StepInput } from "./brain";
import { describeControl, describeEvidence, pageKey, siteKey, viewOf, type Control, type Evidence, type PageView, type RawPage, type ViewContext } from "./classify";
import { COST_OPERATION, preflight } from "./limits";
import { Policy, robotsChecker, type Refused } from "./policy";
import {
  BLOCKER_TEXT, FACT_KINDS, INCONCLUSIVE_REASON, LIMITS, TEXT_SHOWN, limitsWith, outcomeText,
  type Blocker, type BlockerKind, type Fact, type FactKind, type Frame, type Limits, type MustCheck, type Outcome, type PatientTask, type ReasonKind,
  type RunResult, type RunStatus, type Step,
} from "./types";

/**
 * One run of the AI Patient Test: one agent, one task, one clinic's website.
 *
 * The order of a run:
 *   1. the rules that decide whether it may start (limits.ts), before anything is requested;
 *   2. robots.txt for the start page, before a browser is started;
 *   3. open the page; describe it; let the program decide what it can (a bot
 *      check ends the run with nothing concluded; times or a calendar are the
 *      finish line);
 *   4. otherwise the model picks one control from the list the program made;
 *   5. when the model stops, the program itself opens what every run must check
 *      and the agent has not: the contact page, and every link or button that
 *      mentions booking, an appointment, a schedule, a request, new patients or
 *      the patients' portal. The model then chooses again on that page;
 *   6. repeat until the finish line, the end of that list, 15 steps or 90 seconds;
 *   7. the outcome is the most favourable thing that was actually on the pages,
 *      never what the model said. "Phone or contact form only" and "Found no way
 *      to book" are stated only when the whole list was checked.
 *
 * The agent never sends anything. See browser.ts and policy.ts for how that is
 * made impossible, and classify.ts for what is left off the list.
 */

export interface RunInput {
  /** Where the agent starts: the clinic's own website. */
  website: string;
  task: PatientTask;
  /** The clinic the run is for. Null for a run on a test site. */
  clinicId?: string | null;
  clinicName?: string | null;
}

export interface RunDeps {
  /** The browser. Default: headless Chromium. */
  browser?: BrowserFactory;
  /** The model. Default: the one set with setPatientBrain, else Claude. */
  brain?: PatientBrain;
  /** Tighter limits (a test). They can never be looser than the owner's. */
  limits?: Partial<Limits>;
  /** Test sites a test started on this machine, as host:port. In test mode these and intheanswer.ca are all a run may open. */
  testHosts?: string[];
  putFile?: (key: string, data: Buffer, contentType: string) => Promise<string>;
  cost?: (c: CostInput) => Promise<void>;
  log?: (message: string, data?: unknown) => Promise<void> | void;
  /** Is this host another clinic's site? Default: the clinics table. */
  isOtherClinic?: (host: string, clinicId: string | null) => Promise<boolean>;
  now?: () => number;
}

const TIME_UP = Symbol("time up");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const quoted = (s: string) => `"${s.replace(/\s+/g, " ").trim().slice(0, 70)}"`;
const norm = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
const pathOf = (url: string) => { try { const u = new URL(url); return u.pathname + u.search; } catch { return url; } };

/** How a rule that stopped a page maps to a blocker. Test mode is our own limit, not something about the clinic: it makes none. */
const REFUSAL_BLOCKER: Partial<Record<Refused["why"], BlockerKind>> = {
  robots_disallowed: "robots_disallowed",
  provider_disallows_crawlers: "provider_disallows_crawlers",
  provider_opted_out: "provider_opted_out",
  leaves_site: "leaves_site",
};

export interface Seen {
  stepN: number;
  evidence: Evidence;
}

/**
 * The outcome, read from the pages: the most favourable thing that was actually there.
 * Times or a calendar; else a form to ask for an appointment; else a login on the booking
 * path; else a phone number, a general contact form or an address to write to; else nothing.
 */
export function outcomeFrom(seen: Seen[]): { outcome: Outcome; stepN: number; why: string } {
  const booking = seen.find((s) => s.evidence.slots.length > 0 || s.evidence.calendar);
  if (booking) {
    return { outcome: "booking_step", stepN: booking.stepN, why: booking.evidence.slots.length ? `times a patient could pick were shown (${booking.evidence.slots.slice(0, 3).join(", ")})` : "a calendar of days was shown" };
  }
  const form = seen.find((s) => s.evidence.requestForms.length > 0);
  if (form) return { outcome: "request_form", stepN: form.stepN, why: `a form to ask for an appointment was the furthest the agent could get (it ${form.evidence.requestForms[0].why})` };
  const login = seen.find((s) => s.evidence.loginWall) ?? seen.find((s) => s.evidence.loginToBook.length > 0);
  if (login) return { outcome: "needs_login", stepN: login.stepN, why: login.evidence.loginWall ? "the booking path led to a login, and the agent does not log in" : `the only booking control asks for a login (${quoted(login.evidence.loginToBook[0])})` };
  const contact = seen.find((s) => s.evidence.callToBook) ?? seen.find((s) => s.evidence.phones.length > 0) ?? seen.find((s) => s.evidence.contactForms.length > 0) ?? seen.find((s) => s.evidence.emails.length > 0);
  if (contact) return { outcome: "phone_or_contact", stepN: contact.stepN, why: "a phone number or a general way to make contact was all that was on the pages" };
  return { outcome: "no_way", stepN: seen.length ? seen[seen.length - 1].stepN : 1, why: "no times, calendar, form, login, phone number or contact form was on the pages" };
}

/** Something every run must check, while the run is going. */
interface Item {
  key: string;
  label: string;
  why: "booking" | "contact" | "portal";
  kind: "link" | "button";
  href: string | null;
  /** The page it is on (a button can only be pressed there). */
  pageUrl: string;
  booking: boolean;
  state: MustCheck["state"];
  by: MustCheck["by"];
}

type End = { status: RunStatus; reason: string; reasonKind?: ReasonKind };

export async function runPatientTest(input: RunInput, deps: RunDeps = {}): Promise<RunResult> {
  const sql = db();
  const clock = deps.now ?? Date.now;
  const clinicId = input.clinicId ?? null;
  const testHosts = deps.testHosts ?? [];
  const log = async (m: string, d?: unknown) => { await deps.log?.(m, d); };

  let website = input.website.trim();
  if (!/^https?:\/\//i.test(website)) website = `https://${website}`;
  const key = siteKey(website);
  // A shorter wait between pages is for a test's own site only: a real site always gets the polite one.
  const limits = limitsWith({ ...deps.limits, minGapMs: key && testHosts.includes(key) ? deps.limits?.minGapMs ?? LIMITS.minGapMs : LIMITS.minGapMs });

  const result: RunResult = {
    runId: null, status: "refused", outcome: null, reasonKind: null, reason: "", capped: null, website, domain: key ?? "", providerDomain: null, task: input.task,
    steps: [], blockers: [], facts: {}, cancelled: [], frames: [], mustCheck: [], pages: 0, durationMs: 0, costUsd: 0, model: null,
  };

  // 1. May it start at all?
  const pre = await preflight({ website, clinicId, testHosts, limits, now: new Date(clock()) });
  if (!pre.ok || !key) {
    result.reason = pre.ok ? "that is not a web address" : pre.reason;
    await log("patient test refused", { website, reason: result.reason });
    return result;
  }

  const [row] = await sql<{ id: string }[]>`
    insert into patient_test_runs (clinic_id, task_id, task_text, website, domain, mode, status, started_at)
    values (${clinicId}, ${input.task.id}, ${input.task.text}, ${website}, ${key}, 'test', 'running', ${new Date(clock())})
    returning id`;
  const runId = row.id;
  result.runId = runId;
  const started = clock();
  const deadline = started + limits.maxMs;
  const timeLeft = () => deadline - clock();
  /** Wait for something, but never past the end of the run. */
  const within = <T>(p: Promise<T>): Promise<T | typeof TIME_UP> => {
    const left = timeLeft();
    if (left <= 0) return Promise.resolve(TIME_UP);
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([p, new Promise<typeof TIME_UP>((r) => { timer = setTimeout(() => r(TIME_UP), left); })]).finally(() => clearTimeout(timer));
  };

  const policy = new Policy({ clinicKey: key, clinicId, mode: "test", testHosts, robots: robotsChecker(testHosts), isOtherClinic: deps.isOtherClinic });
  const put = deps.putFile ?? storePutFile;
  const brain = deps.brain ?? patientBrain();
  const seen: Seen[] = [];
  const items = new Map<string, Item>();
  const frameWrites: Promise<void>[] = [];
  const addBlocker = (kind: BlockerKind, stepN: number, evidence: string) => {
    if (result.blockers.some((b) => b.kind === kind && b.evidence === evidence)) return;
    result.blockers.push({ kind, text: BLOCKER_TEXT[kind], stepN: Math.max(1, stepN), evidence: evidence.replace(/\s+/g, " ").trim().slice(0, 300) });
  };
  const inconclusive = (reasonKind: ReasonKind, detail: string): End => ({ status: "inconclusive", reasonKind, reason: `${INCONCLUSIVE_REASON[reasonKind]}: ${detail}` });
  /** A page that did not load: was it slow, or broken? */
  const troubleKind = (error: string | undefined): "timeout" | "site_error" => (/time(d)? ?out|timeout|aborted/i.test(error ?? "") ? "timeout" : "site_error");

  let session: BrowserSession | null = null;
  let end: End | null = null;
  // The hard timer: whatever is in flight when the time is up, the browser is closed a moment later.
  const watchdog = setTimeout(() => void session?.close().catch(() => {}), limits.maxMs + 3000);

  try {
    // 2. robots.txt for the start page, before a browser exists.
    const first = await policy.document(website);
    if (!first.ok) {
      end = first.why === "robots_disallowed"
        ? { status: "not_allowed", reason: `robots.txt does not allow our crawler on the start page (${first.evidence}): nothing was opened` }
        : inconclusive("blocked_link", first.evidence);
    } else {
      session = await (deps.browser ?? chromiumBrowser)({
        policy, testHosts,
        onFrame: (jpeg) => {
          if (frameWrites.length >= limits.maxFrames) return;
          const n = frameWrites.length + 1;
          const atMs = clock() - started;
          frameWrites.push(put(`patient-test/${runId}/frame-${String(n).padStart(3, "0")}.jpg`, jpeg, "image/jpeg").then((file) => { result.frames.push({ n, atMs, file }); }, () => {}));
        },
      });
      end = await explore(session);
    }
  } catch (e) {
    end = { status: "failed", reason: `an error on our side: ${(e as Error).message.slice(0, 200)}` };
    result.outcome = null;
  } finally {
    clearTimeout(watchdog);
    await session?.close().catch(() => {});
    await Promise.allSettled(frameWrites);
  }

  result.status = end.status;
  result.reason = end.reason;
  result.reasonKind = end.status === "inconclusive" ? end.reasonKind ?? "site_error" : null;
  if (end.status !== "done") result.outcome = null;
  result.frames.sort((a, b) => a.n - b.n);
  result.cancelled = [...policy.cancelled];
  result.providerDomain = policy.providerKey;
  result.pages = result.steps.length;
  result.mustCheck = [...items.values()].map((i) => ({ label: i.label, why: i.why, state: i.state, by: i.by }));
  result.durationMs = clock() - started;
  await sql`
    update patient_test_runs set status=${result.status}, outcome=${result.outcome}, reason_kind=${result.reasonKind}, reason=${result.reason.slice(0, 500)}, capped=${result.capped},
      provider_domain=${result.providerDomain}, pages=${result.pages}, duration_ms=${result.durationMs},
      blockers=${sql.json(result.blockers as never)}, facts=${sql.json(result.facts as never)}, cancelled=${sql.json(result.cancelled as never)},
      frames=${sql.json(result.frames as never)}, must_check=${sql.json(result.mustCheck as never)}, model=${result.model}, cost_usd=${result.costUsd},
      last_error=${result.status === "failed" ? result.reason.slice(0, 500) : null}, finished_at=${new Date(clock())}
    where id=${runId}`;
  await log("patient test finished", { runId, status: result.status, outcome: result.outcome, reasonKind: result.reasonKind, steps: result.steps.length, costUsd: result.costUsd });
  return result;

  // -------------------------------------------------------------------------

  async function explore(s: BrowserSession): Promise<End> {
    const visited = new Set<string>();
    const pressedOn = new Map<string, Set<string>>();
    let lastOpen = -Infinity;
    let bookingContext = false;
    /** The page a booking control led to: pages under it are still on the booking path. */
    let bookingRoot: string | null = null;
    let bookingControlsSeen = 0;
    let note: string | null = null;
    let badChoices = 0;
    let modelFailures = 0;
    /** The model has more to choose on the page in front of us. False once it stops there; true again on a new page. */
    let agentHere = true;
    /** A must-check control the agent was not allowed to open (robots.txt, an opt-out, a site it may not go to). */
    let blocked: string | null = null;
    /** A must-check page that did not load for a reason a second try might fix. */
    let trouble: { kind: "timeout" | "site_error"; detail: string } | null = null;

    const ctx = (page: RawPage): ViewContext => ({
      clinicKey: key!, providerKey: policy.providerKey, visited, pressedHere: pressedOn.get(pageKey(page.url)), bookingContext,
    });
    const itemKey = (c: Pick<Control, "kind" | "leads" | "href" | "label">, pageUrl: string) =>
      c.kind === "link" && c.leads !== "inpage" ? `open|${pageKey(c.href!)}` : `press|${pageKey(pageUrl)}|${c.label.toLowerCase()}`;
    /** Put on the list everything on this page that every run must check. The whole page is read: menu and footer too. */
    const noteItems = (view: PageView, page: RawPage) => {
      for (const c of view.all) {
        if (!c.must) continue;
        const k = itemKey(c, page.url);
        if (!items.has(k)) items.set(k, { key: k, label: c.label, why: c.must, kind: c.kind === "link" && c.leads !== "inpage" ? "link" : "button", href: c.href, pageUrl: page.url, booking: c.booking, state: "pending", by: null });
      }
    };
    const nextPending = (): Item | null => {
      const pending = [...items.values()].filter((i) => i.state === "pending");
      return pending.find((i) => i.why !== "contact") ?? pending[0] ?? null; // booking and the portal before the contact page
    };

    /** Open an address in the tab, after the wait the crawler page promises. */
    const open = async (url: string, booking: boolean): Promise<NavResult | typeof TIME_UP> => {
      const gap = lastOpen + limits.minGapMs - clock();
      if (gap > 0) await sleep(Math.min(gap, Math.max(0, timeLeft())));
      if (timeLeft() <= 0) return TIME_UP;
      policy.stepN = result.steps.length + 1;
      policy.followingBooking = booking;
      try {
        return await within(s.goto(url, Math.max(1, Math.min(limits.pageTimeoutMs, timeLeft()))));
      } finally {
        policy.followingBooking = false;
        lastOpen = clock();
      }
    };

    type Cur = { page: RawPage; view: PageView; step: Step };
    /** Describe the page the tab is on, take its picture, store the step. */
    const look = async (action: Step["action"], control: Pick<Control, "label" | "leads"> | null, nav: NavResult, by: Step["chosenBy"], captionOver?: string): Promise<Cur | typeof TIME_UP> => {
      const n = result.steps.length + 1;
      policy.stepN = n;
      const page = await within(s.snapshot());
      if (page === TIME_UP) return TIME_UP;
      visited.add(pageKey(page.url));
      const arrived = items.get(`open|${pageKey(page.url)}`);
      if (arrived && arrived.state === "pending") { arrived.state = "opened"; arrived.by = by; }
      const view = viewOf(page, ctx(page));
      noteItems(view, page);
      const shot = await within(s.screenshot());
      const screenshot = shot && shot !== TIME_UP ? await put(`patient-test/${runId}/step-${String(n).padStart(2, "0")}.jpg`, shot, "image/jpeg").catch(() => null) : null;
      const onProvider = !!policy.providerKey && siteKey(page.url) === policy.providerKey;
      const toProvider = onProvider && control?.leads === "outside";
      const caption = captionOver
        ?? (action === "open" ? "Opened the clinic's website."
          : action === "follow"
            ? (by === "agent"
              ? (toProvider ? `Followed ${quoted(control!.label)} to the booking page on ${policy.providerKey}.` : `Followed the link ${quoted(control!.label)}.`)
              : (toProvider ? `Checked ${quoted(control!.label)}, which leads to the booking page on ${policy.providerKey}.` : `Checked the link ${quoted(control!.label)}.`))
            : by === "agent" ? `Pressed ${quoted(control!.label)}.` : `Checked the button ${quoted(control!.label)}.`);
      const step: Step = { n, url: page.url, title: page.title.slice(0, 200), caption, action, pressed: control?.label ?? null, chosenBy: by, screenshot, atMs: clock() - started, httpStatus: nav.status ?? page.status };
      result.steps.push(step);
      seen.push({ stepN: n, evidence: view.evidence });
      bookingControlsSeen += view.evidence.bookingControls;
      if (view.evidence.refusedBooking.length) blocked ??= `${quoted(view.evidence.refusedBooking[0])} leads to a site the agent never opens`;
      await sql`
        insert into patient_test_steps (run_id, n, url, title, caption, action, pressed, chosen_by, screenshot, at_ms, http_status, text, offered, evidence)
        values (${runId}, ${n}, ${step.url}, ${step.title}, ${caption}, ${action}, ${step.pressed}, ${by}, ${screenshot}, ${step.atMs}, ${step.httpStatus},
                ${page.text}, ${sql.json(view.controls.map((c) => ({ n: c.n, kind: c.kind, label: c.label, href: c.href, leads: c.leads, booking: c.booking, must: c.must })) as never)},
                ${sql.json(view.evidence as never)})`;
      if ((step.httpStatus ?? 200) >= 400 && !view.evidence.botCheck) addBlocker("page_error", n, `HTTP ${step.httpStatus} at ${pathOf(page.url)}`);
      for (const f of view.evidence.patientFiles) addBlocker("download_form", n, `Link: ${quoted(f)}`);
      return { page, view, step };
    };

    // 3. The start page.
    const nav0 = await open(website, false);
    if (nav0 === TIME_UP) return inconclusive("timeout", "the start page did not answer in time");
    if (!nav0.ok) {
      if (nav0.refused) return nav0.refused.why === "robots_disallowed" ? { status: "not_allowed", reason: `the start page could not be opened: ${nav0.refused.evidence}` } : inconclusive("blocked_link", nav0.refused.evidence);
      return inconclusive(troubleKind(nav0.error), nav0.error ?? "no answer");
    }
    const first = await look("open", null, nav0, "program");
    if (first === TIME_UP) return inconclusive("timeout", "the start page did not answer in time");
    let cur: Cur = first;
    if ((cur.step.httpStatus ?? 200) >= 400 && !cur.view.evidence.botCheck) return inconclusive("site_error", `the start page answered HTTP ${cur.step.httpStatus}`);

    for (;;) {
      const ev = cur.view.evidence;
      // A page that is nothing but a bot check: stop at once, conclude nothing, try nothing else in this run.
      if (ev.botCheck) {
        addBlocker("bot_check", cur.step.n, `Page title: ${quoted(cur.page.title || cur.page.text.slice(0, 60))} at ${pathOf(cur.page.url)}`);
        return inconclusive("bot_check", `the page at ${pathOf(cur.page.url)} is a check that the visitor is a person, and the agent does not try to pass one`);
      }
      // Times or a calendar: the finish line.
      if (ev.slots.length || ev.calendar) {
        result.outcome = "booking_step";
        return { status: "done", reason: `the agent reached the last step before a booking: ${outcomeFrom([{ stepN: cur.step.n, evidence: ev }]).why}. It picked nothing.` };
      }
      if (result.steps.length >= limits.maxPages) { result.capped = "pages"; break; }
      if (timeLeft() < 1500) { result.capped = "time"; break; }

      let chosen: { control: Control; by: Step["chosenBy"] } | null = null;

      // 4. The model picks one control from the list.
      if (agentHere && modelFailures < 2 && cur.view.controls.length) {
        const page = cur.page;
        const stepInput: StepInput = {
          task: input.task.text, clinicName: input.clinicName ?? null,
          page: { url: page.url, title: page.title, text: page.text.slice(0, TEXT_SHOWN) },
          seen: describeEvidence(ev),
          controls: cur.view.controls.map((c) => describeControl(c, ctx(page))),
          history: result.steps.map((st) => st.caption),
          left: { steps: limits.maxPages - result.steps.length, seconds: Math.max(0, Math.round(timeLeft() / 1000)) },
          note,
        };
        note = null;
        let out;
        try {
          out = await within(brain(stepInput, { timeoutMs: timeLeft() }));
        } catch {
          modelFailures++; // twice: the program goes on alone, and the run cannot end in "nothing found"
          continue;
        }
        if (out === TIME_UP) { result.capped = "time"; break; }
        result.costUsd += out.costUsd;
        result.model = out.model ?? result.model;
        if (out.costUsd > 0) {
          const c: CostInput = { provider: "anthropic", operation: COST_OPERATION, units: { ...(out.usage ?? {}), model: out.model, runId } as never, costUsd: out.costUsd, clinicId };
          await (deps.cost ? deps.cost(c) : recordCost(null, c));
        }
        const d = out.decision;
        keepFacts(d.facts, page, cur.step.n);
        await sql`update patient_test_steps set decision=${sql.json({ action: d.action, control: d.control, reason: String(d.reason ?? "").slice(0, 300) } as never)} where run_id=${runId} and n=${cur.step.n}`;
        if (d.action === "stop") agentHere = false;
        else {
          const control = cur.view.controls.find((c) => c.n === d.control);
          if (control) chosen = { control, by: "agent" };
          else if (++badChoices >= 2) agentHere = false; // a number that is not on the list is not a control: nothing is pressed
          else {
            note = `${d.control ?? "That"} is not a number on the list. Choose one that is listed, or stop.`;
            continue;
          }
        }
      }

      // 5. The model has nothing more here: the program opens what every run must check and nobody has.
      if (!chosen) {
        agentHere = false;
        const item = nextPending();
        if (!item) break; // the list is done
        if (item.kind === "link") {
          chosen = { control: { n: 0, ref: "", kind: "link", label: item.label, href: item.href, leads: siteKey(item.href!) === key ? "same" : siteKey(item.href!) === policy.providerKey ? "provider" : "outside", booking: item.booking, portal: item.why === "portal", must: item.why, frame: 0 }, by: "program" };
        } else if (pageKey(cur.page.url) !== pageKey(item.pageUrl)) {
          // A button can only be pressed on its own page: go back there first.
          const back = await open(item.pageUrl, false);
          if (back === TIME_UP) { result.capped = "time"; break; }
          if (!back.ok) { item.state = "opened"; item.by = "program"; continue; } // its page is gone: there is nothing to press
          const again = await look("open", null, back, "program", `Went back to the page with ${quoted(item.label)}.`);
          if (again === TIME_UP) { result.capped = "time"; break; }
          cur = again;
          continue;
        } else {
          const control = cur.view.all.find((c) => itemKey(c, cur.page.url) === item.key);
          if (!control) { item.state = "opened"; item.by = "program"; continue; } // no longer on the page
          chosen = { control, by: "program" };
        }
      }

      // Act: open the link, or press the control.
      const { control, by } = chosen;
      const item = items.get(itemKey(control, cur.page.url));
      const follows = control.kind === "link" && control.leads !== "inpage";
      let nav: NavResult | typeof TIME_UP;
      if (follows) {
        visited.add(pageKey(control.href!)); // opened or refused, it is not offered again
        nav = await open(control.href!, control.booking);
      } else {
        const here = pageKey(cur.page.url);
        pressedOn.set(here, (pressedOn.get(here) ?? new Set()).add(control.label));
        policy.stepN = result.steps.length + 1;
        policy.followingBooking = control.booking;
        try {
          nav = await within(s.press(control.ref, Math.max(1, Math.min(limits.pageTimeoutMs, timeLeft()))));
        } finally {
          policy.followingBooking = false;
        }
      }
      if (nav === TIME_UP) { result.capped = "time"; break; }
      if (!nav.ok) {
        if (nav.refused) {
          const kind = REFUSAL_BLOCKER[nav.refused.why];
          if (kind) addBlocker(kind, cur.step.n, `${quoted(control.label)}: ${nav.refused.evidence}`);
          if (item) { item.state = "refused"; item.by = by; }
          if (control.must) blocked ??= `${quoted(control.label)}: ${nav.refused.evidence}`;
          note = `${quoted(control.label)} could not be opened. Choose another, or stop.`;
        } else {
          addBlocker("page_error", cur.step.n, `${quoted(control.label)} did not open (${nav.error ?? "no answer"})`);
          if (item) { item.state = "opened"; item.by = by; }
          if (control.must) trouble ??= { kind: troubleKind(nav.error), detail: `${quoted(control.label)} did not open` };
          note = `${quoted(control.label)} did not open. Choose another, or stop.`;
        }
        cur = { ...cur, view: viewOf(cur.page, ctx(cur.page)) }; // the list without what was just tried
        continue;
      }
      if (item) { item.state = "opened"; item.by = by; }
      if (control.must && (nav.status ?? 200) >= 500) trouble ??= { kind: "site_error", detail: `${quoted(control.label)} answered HTTP ${nav.status}` };
      const onProviderNow = !!policy.providerKey && siteKey(nav.url) === policy.providerKey;
      const underBookingPage = bookingRoot != null && pageKey(nav.url).startsWith(bookingRoot);
      bookingContext = control.booking || onProviderNow || (bookingContext && (!nav.navigated || underBookingPage));
      if (control.booking && nav.navigated) bookingRoot = pageKey(nav.url);
      if (!bookingContext) bookingRoot = null;
      const next = await look(follows ? "follow" : "press", control, nav, by);
      if (next === TIME_UP) { result.capped = "time"; break; }
      cur = next;
      agentHere = true; // a new page: the agent chooses again
    }

    // 7. The outcome, from what was on the pages.
    const o = outcomeFrom(seen);
    const at = seen.find((x) => x.stepN === o.stepN);
    const atStep = result.steps.find((x) => x.n === o.stepN);
    const secs = Math.round((clock() - started) / 1000);
    const pending = [...items.values()].filter((i) => i.state === "pending");
    if (result.capped === "time") addBlocker("time_limit", result.steps.length, `${result.steps.length} step(s) in ${secs} seconds; the limit is ${Math.round(limits.maxMs / 1000)} seconds`);
    if (result.capped === "pages") addBlocker("page_limit", result.steps.length, `${result.steps.length} steps; the limit is ${limits.maxPages}`);
    const sent = policy.cancelledThatCount;
    for (const c of sent.slice(0, 3)) addBlocker("sends_data", c.stepN, `${c.method} to ${c.host}${c.path} was cancelled`);
    const limitNote = result.capped ? ` (the run ended at its ${result.capped === "time" ? "time" : "page"} limit)` : "";

    // A request form or a login was seen: it stands, whatever was left unchecked. Something better may exist; nothing worse can.
    if (o.outcome === "request_form" && at) {
      const f = at.evidence.requestForms[0];
      addBlocker("form_only", o.stepN, f.fields.length ? `Form fields: ${f.fields.join(", ")}` : `A form with the button ${quoted(f.submit || "Send")}`);
      result.outcome = "request_form";
      return { status: "done", reason: `${o.why}${limitNote}` };
    }
    if (o.outcome === "needs_login" && at) {
      addBlocker("login_required", o.stepN, at.evidence.loginWall
        ? `${atStep?.pressed ? `${quoted(atStep.pressed)} led to ` : ""}the page ${quoted(atStep?.title || "untitled")} at ${pathOf(atStep?.url ?? "")}, which asks for a login`
        : `Control: ${quoted(at.evidence.loginToBook[0])}`);
      result.outcome = "needs_login";
      return { status: "done", reason: `${o.why}${limitNote}` };
    }

    // "Phone or contact form only" and "Found no way to book" say that nothing better exists. That is said only
    // when everything on the list was checked and nothing of ours stood in the way.
    if (sent.length) return inconclusive("sends_data", `${sent[0].method} to ${sent[0].host} was cancelled, and a booking tool may be behind it`);
    if (blocked) return inconclusive("blocked_link", blocked);
    if (trouble) return inconclusive(trouble.kind, trouble.detail);
    if (modelFailures >= 2) return inconclusive("model", "the model did not answer, so the agent could not look for itself");
    if (pending.length) {
      return inconclusive("ran_out_of_time", `${pending.length} page(s) every run must check were not reached before the ${result.capped === "pages" ? "page" : "time"} limit (${pending.slice(0, 3).map((i) => quoted(i.label)).join(", ")})`);
    }
    if (o.outcome === "phone_or_contact" && at) {
      const e = at.evidence;
      addBlocker("phone_or_contact", o.stepN, e.callToBook ?? (e.phones.length ? `Phone number on the page: ${e.phones[0]}`
        : e.contactForms.length ? `A general contact form (${e.contactForms[0].fields.join(", ") || "no labels"})` : `Email address on the page: ${e.emails[0]}`));
    }
    if (o.outcome === "no_way" && bookingControlsSeen === 0) {
      addBlocker("no_booking_control", o.stepN, `No link or button with words such as book, appointment or schedule on the ${result.steps.length} page(s) opened`);
    }
    result.outcome = o.outcome;
    return { status: "done", reason: o.outcome === "no_way" ? `${outcomeText("no_way", result.steps.length)}: ${o.why}${limitNote}` : `${o.why}${limitNote}` };
  }

  /** A fact is kept only when its quote is on the page, word for word. One per kind: the first found. */
  function keepFacts(facts: { kind: string; value: string; quote: string }[] | undefined, page: RawPage, stepN: number) {
    const text = norm(page.text);
    for (const f of facts ?? []) {
      const kind = f.kind as FactKind;
      if (!FACT_KINDS.includes(kind) || result.facts[kind]) continue;
      const quote = norm(f.quote ?? "");
      if (quote.length < 8 || quote.length > 400 || !text.includes(quote)) continue;
      const fact: Fact = { value: norm(f.value ?? "").slice(0, 160), quote, stepN };
      result.facts[kind] = fact;
    }
  }
}

export type { RunResult, Frame, Blocker };
