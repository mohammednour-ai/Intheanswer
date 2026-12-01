import { db } from "../db";
import { recordCost, type CostInput } from "../jobs/queue";
import { putFile as storePutFile } from "../storage";
import { chromiumBrowser, type BrowserFactory, type BrowserSession, type NavResult } from "./browser";
import { patientBrain, type PatientBrain, type StepInput } from "./brain";
import { describeControl, describeEvidence, pageKey, siteKey, viewOf, type Control, type Evidence, type PageView, type RawPage, type ViewContext } from "./classify";
import { COST_OPERATION, preflight } from "./limits";
import { Policy, robotsChecker, type Refused } from "./policy";
import {
  BLOCKER_TEXT, FACT_KINDS, LIMITS, TEXT_SHOWN, limitsWith,
  type Blocker, type BlockerKind, type Fact, type FactKind, type Frame, type Limits, type Outcome, type PatientTask, type RunResult, type RunStatus, type Step,
} from "./types";

/**
 * One run of the AI Patient Test: one agent, one task, one clinic's website.
 *
 * The order of a run:
 *   1. the rules that decide whether it may start (limits.ts), before anything is requested;
 *   2. robots.txt for the start page, before a browser is started;
 *   3. open the page; describe it; let the program decide what it can (a login,
 *      a human check, times or a calendar: the finish line);
 *   4. otherwise the model picks one control from the list the program made;
 *   5. repeat until the finish line, a stop, 15 steps or 90 seconds;
 *   6. the outcome is read from what was on the pages, not from what the model said.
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

/** How a rule that stopped a page maps to a blocker. Test mode is our own limit, not something about the clinic: it makes none. */
const REFUSAL_BLOCKER: Partial<Record<Refused["why"], BlockerKind>> = {
  robots_disallowed: "robots_disallowed",
  provider_disallows_crawlers: "provider_disallows_crawlers",
  provider_opted_out: "provider_opted_out",
  leaves_site: "leaves_site",
};

interface Seen {
  stepN: number;
  evidence: Evidence;
}

/** The outcome, read from the pages: the strongest thing that was actually there. */
export function outcomeFrom(seen: Seen[]): { outcome: Outcome; stepN: number; why: string } {
  const booking = seen.find((s) => s.evidence.slots.length > 0 || s.evidence.calendar);
  if (booking) {
    return { outcome: "booking_step", stepN: booking.stepN, why: booking.evidence.slots.length ? `times a patient could pick were shown (${booking.evidence.slots.slice(0, 3).join(", ")})` : "a calendar of days was shown" };
  }
  const form = seen.find((s) => s.evidence.requestForms.some((f) => f.kind === "appointment")) ?? seen.find((s) => s.evidence.requestForms.length > 0);
  if (form) return { outcome: "request_form", stepN: form.stepN, why: "a form to fill in and send was the furthest the agent could get" };
  const phone = seen.find((s) => s.evidence.callToBook) ?? seen.find((s) => s.evidence.phones.length > 0);
  if (phone) return { outcome: "phone_only", stepN: phone.stepN, why: "a phone number was the only way to book that was on the pages" };
  return { outcome: "no_way", stepN: seen.length ? seen[seen.length - 1].stepN : 1, why: "no times, calendar, form or phone number was on the pages the agent opened" };
}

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
    runId: null, status: "refused", outcome: null, reason: "", capped: null, website, domain: key ?? "", providerDomain: null, task: input.task,
    steps: [], blockers: [], facts: {}, cancelled: [], frames: [], pages: 0, durationMs: 0, costUsd: 0, model: null,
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
  const frameWrites: Promise<void>[] = [];
  const addBlocker = (kind: BlockerKind, stepN: number, evidence: string) => {
    if (result.blockers.some((b) => b.kind === kind && b.evidence === evidence)) return;
    result.blockers.push({ kind, text: BLOCKER_TEXT[kind], stepN: Math.max(1, stepN), evidence: evidence.replace(/\s+/g, " ").trim().slice(0, 300) });
  };

  let session: BrowserSession | null = null;
  let end: { status: RunStatus; reason: string } | null = null;
  // The hard timer: whatever is in flight when the time is up, the browser is closed a moment later.
  const watchdog = setTimeout(() => void session?.close().catch(() => {}), limits.maxMs + 3000);

  try {
    // 2. robots.txt for the start page, before a browser exists.
    const first = await policy.document(website);
    if (!first.ok) {
      end = first.why === "robots_disallowed"
        ? { status: "not_allowed", reason: `robots.txt does not allow our crawler on the start page (${first.evidence}): nothing was opened` }
        : { status: "inconclusive", reason: first.evidence };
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
  if (end.status !== "done") result.outcome = null;
  result.frames.sort((a, b) => a.n - b.n);
  result.cancelled = [...policy.cancelled];
  result.providerDomain = policy.providerKey;
  result.pages = result.steps.length;
  result.durationMs = clock() - started;
  await sql`
    update patient_test_runs set status=${result.status}, outcome=${result.outcome}, reason=${result.reason.slice(0, 500)}, capped=${result.capped},
      provider_domain=${result.providerDomain}, pages=${result.pages}, duration_ms=${result.durationMs},
      blockers=${sql.json(result.blockers as never)}, facts=${sql.json(result.facts as never)}, cancelled=${sql.json(result.cancelled as never)},
      frames=${sql.json(result.frames as never)}, model=${result.model}, cost_usd=${result.costUsd},
      last_error=${result.status === "failed" ? result.reason.slice(0, 500) : null}, finished_at=${new Date(clock())}
    where id=${runId}`;
  await log("patient test finished", { runId, status: result.status, outcome: result.outcome, steps: result.steps.length, costUsd: result.costUsd });
  return result;

  // -------------------------------------------------------------------------

  async function explore(s: BrowserSession): Promise<{ status: RunStatus; reason: string }> {
    const visited = new Set<string>();
    const pressedOn = new Map<string, Set<string>>();
    let lastOpen = -Infinity;
    let bookingContext = false;
    let bookingControlsOffered = 0;
    let note: string | null = null;
    let badChoices = 0;
    let modelFailures = 0;
    /** A booking control the agent chose and was not allowed to open (robots.txt, an opt-out, a site it may not go to). */
    let bookingRefused: string | null = null;

    const ctx = (page: RawPage): ViewContext => ({
      clinicKey: key!, providerKey: policy.providerKey, visited, pressedHere: pressedOn.get(pageKey(page.url)), bookingContext,
    });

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

    /** Describe the page the tab is on, take its picture, store the step. */
    const look = async (action: Step["action"], control: Control | null, nav: NavResult): Promise<{ page: RawPage; view: PageView; step: Step } | typeof TIME_UP> => {
      const n = result.steps.length + 1;
      policy.stepN = n;
      const page = await within(s.snapshot());
      if (page === TIME_UP) return TIME_UP;
      visited.add(pageKey(page.url));
      const view = viewOf(page, ctx(page));
      const shot = await within(s.screenshot());
      const screenshot = shot && shot !== TIME_UP ? await put(`patient-test/${runId}/step-${String(n).padStart(2, "0")}.jpg`, shot, "image/jpeg").catch(() => null) : null;
      const onProvider = !!policy.providerKey && siteKey(page.url) === policy.providerKey;
      const caption =
        action === "open" ? "Opened the clinic's website."
        : action === "follow" ? (onProvider && control?.leads === "outside" ? `Followed ${quoted(control.label)} to the booking page on ${policy.providerKey}.` : `Followed the link ${quoted(control!.label)}.`)
        : `Pressed ${quoted(control!.label)}.`;
      const step: Step = { n, url: page.url, title: page.title.slice(0, 200), caption, action, pressed: control?.label ?? null, screenshot, atMs: clock() - started, httpStatus: nav.status ?? page.status };
      result.steps.push(step);
      seen.push({ stepN: n, evidence: view.evidence });
      bookingControlsOffered += view.evidence.bookingControls;
      await sql`
        insert into patient_test_steps (run_id, n, url, title, caption, action, pressed, screenshot, at_ms, http_status, text, offered, evidence)
        values (${runId}, ${n}, ${step.url}, ${step.title}, ${caption}, ${action}, ${step.pressed}, ${screenshot}, ${step.atMs}, ${step.httpStatus},
                ${page.text}, ${sql.json(view.controls.map((c) => ({ n: c.n, kind: c.kind, label: c.label, href: c.href, leads: c.leads, booking: c.booking })) as never)},
                ${sql.json(view.evidence as never)})`;
      if ((step.httpStatus ?? 200) >= 400 && !view.evidence.humanCheck) addBlocker("page_error", n, `HTTP ${step.httpStatus} at ${new URL(page.url).pathname}`);
      for (const f of view.evidence.patientFiles) addBlocker("download_form", n, `Link: ${quoted(f)}`);
      return { page, view, step };
    };

    /** What ends the run without an outcome, or with the finish line, on the page in front of us. */
    const decided = (cur: { page: RawPage; view: PageView; step: Step }): { status: RunStatus; reason: string } | null => {
      const ev = cur.view.evidence;
      if (ev.humanCheck) {
        addBlocker("human_check", cur.step.n, `Page title: ${quoted(cur.page.title || cur.page.text.slice(0, 60))}`);
        return { status: "stopped", reason: "a check that the visitor is a person stood in the way: the agent does not try to pass one" };
      }
      if (ev.loginWall) {
        addBlocker("login_required", cur.step.n, `Page title: ${quoted(cur.page.title || cur.page.h1)}`);
        return { status: "stopped", reason: "a login stood in the way: the agent does not log in or create an account" };
      }
      if (ev.slots.length || ev.calendar) {
        result.outcome = "booking_step";
        return { status: "done", reason: `the agent reached the last step before a booking: ${outcomeFrom([{ stepN: cur.step.n, evidence: ev }]).why}. It picked nothing.` };
      }
      return null;
    };

    // 3. The start page.
    const nav0 = await open(website, false);
    if (nav0 === TIME_UP) return { status: "inconclusive", reason: "the site did not answer in time" };
    if (!nav0.ok) {
      if (nav0.refused) return { status: nav0.refused.why === "robots_disallowed" ? "not_allowed" : "inconclusive", reason: `the start page could not be opened: ${nav0.refused.evidence}` };
      return { status: "inconclusive", reason: `the site did not load (${nav0.error ?? "no answer"})` };
    }
    const first = await look("open", null, nav0);
    if (first === TIME_UP) return { status: "inconclusive", reason: "the site did not answer in time" };
    let cur: { page: RawPage; view: PageView; step: Step } = first;
    if ((cur.step.httpStatus ?? 200) >= 400 && !cur.view.evidence.humanCheck) return { status: "inconclusive", reason: `the site answered with an error (HTTP ${cur.step.httpStatus})` };

    for (;;) {
      const done = decided(cur);
      if (done) return done;
      if (result.steps.length >= limits.maxPages) { result.capped = "pages"; break; }
      if (timeLeft() < 1500) { result.capped = "time"; break; }
      if (!cur.view.controls.length) break;

      // 4. The model picks one control from the list.
      const stepInput: StepInput = {
        task: input.task.text, clinicName: input.clinicName ?? null,
        page: { url: cur.page.url, title: cur.page.title, text: cur.page.text.slice(0, TEXT_SHOWN) },
        seen: describeEvidence(cur.view.evidence),
        controls: cur.view.controls.map((c) => describeControl(c, ctx(cur.page))),
        history: result.steps.map((st) => st.caption),
        left: { steps: limits.maxPages - result.steps.length, seconds: Math.max(0, Math.round(timeLeft() / 1000)) },
        note,
      };
      note = null;
      let out;
      try {
        out = await within(brain(stepInput, { timeoutMs: timeLeft() }));
      } catch (e) {
        if (++modelFailures >= 2) return { status: "inconclusive", reason: `the model did not answer (${(e as Error).message.slice(0, 120)})` };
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
      keepFacts(d.facts, cur.page, cur.step.n);
      await sql`update patient_test_steps set decision=${sql.json({ action: d.action, control: d.control, reason: String(d.reason ?? "").slice(0, 300) } as never)} where run_id=${runId} and n=${cur.step.n}`;
      if (d.action === "stop") break;
      const control = cur.view.controls.find((c) => c.n === d.control);
      if (!control) {
        // A number that is not on the list is not a control: nothing is pressed.
        if (++badChoices >= 2) break;
        note = `${d.control ?? "That"} is not a number on the list. Choose one that is listed, or stop.`;
        continue;
      }

      // 5. Act: open the link, or press the control.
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
          if (control.booking) bookingRefused ??= `${quoted(control.label)}: ${nav.refused.evidence}`;
          note = `${quoted(control.label)} could not be opened. Choose another, or stop.`;
        } else {
          addBlocker("page_error", cur.step.n, `${quoted(control.label)} did not open (${nav.error ?? "no answer"})`);
          note = `${quoted(control.label)} did not open. Choose another, or stop.`;
        }
        cur = { ...cur, view: viewOf(cur.page, ctx(cur.page)) }; // the list without what was just tried
        continue;
      }
      bookingContext = control.booking || (bookingContext && !nav.navigated) || (!!policy.providerKey && siteKey(nav.url) === policy.providerKey);
      const next = await look(follows ? "follow" : "press", control, nav);
      if (next === TIME_UP) { result.capped = "time"; break; }
      cur = next;
    }

    // 6. The outcome, from what was on the pages.
    const o = outcomeFrom(seen);
    const secs = Math.round((clock() - started) / 1000);
    if (result.capped === "time") addBlocker("time_limit", result.steps.length, `${result.steps.length} step(s) in ${secs} seconds; the limit is ${Math.round(limits.maxMs / 1000)} seconds`);
    if (result.capped === "pages") addBlocker("page_limit", result.steps.length, `${result.steps.length} steps; the limit is ${limits.maxPages}`);
    const sent = policy.cancelledThatCount;
    for (const c of sent.slice(0, 3)) addBlocker("sends_data", c.stepN, `${c.method} to ${c.host}${c.path} was cancelled`);
    const ev = seen.find((x) => x.stepN === o.stepN)?.evidence;
    if (o.outcome === "request_form" && ev) {
      const f = ev.requestForms.find((x) => x.kind === "appointment") ?? ev.requestForms[0];
      addBlocker("form_only", o.stepN, f.fields.length ? `Form fields: ${f.fields.join(", ")}` : `A form with the button ${quoted(f.submit || "Send")}`);
    }
    if (o.outcome === "phone_only" && ev) addBlocker("phone_only", o.stepN, ev.callToBook ?? `Phone number on the page: ${ev.phones[0]}`);
    if (o.outcome === "no_way" && bookingControlsOffered === 0) {
      addBlocker("no_booking_control", o.stepN, `No link or button with words such as book, appointment or schedule on the ${result.steps.length} page(s) opened`);
    }
    // We do not say "no way to book", or "phone only", when a request we cancelled may be why nothing was found.
    if ((o.outcome === "no_way" || o.outcome === "phone_only") && sent.length) {
      return { status: "inconclusive", reason: `a page tried to send data and that was cancelled (${sent[0].method} to ${sent[0].host}): a booking tool may be behind it, so nothing is concluded` };
    }
    // Nor when a booking control was there and our own rules kept the agent from opening it.
    if ((o.outcome === "no_way" || o.outcome === "phone_only") && bookingRefused) {
      return { status: "inconclusive", reason: `a booking control was on the site, but the agent may not open where it leads (${bookingRefused}), so nothing is concluded` };
    }
    result.outcome = o.outcome;
    return { status: "done", reason: `${o.why}${result.capped ? ` (the run ended at its ${result.capped === "time" ? "time" : "page"} limit)` : ""}` };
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
