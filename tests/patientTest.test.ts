import fs from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, db } from "@/lib/db";
import { resetEnvForTests } from "@/lib/env";
import { fetchPage } from "@/lib/adapters/http";
import { addOptOut, isOptedOut, resetOptOutCache } from "@/lib/adapters/optout";
import { handlers } from "@/lib/jobs/handlers";
import "@/lib/jobs/register";
import { CLAUDE_JOBS, HEAVY_JOBS } from "@/lib/jobs/worker";
import type { PatientBrain, StepInput } from "@/lib/patientTest/brain";
import { chromiumBrowser, type BrowserFactory, type BrowserSession } from "@/lib/patientTest/browser";
import { refusal, viewOf, type RawElement, type RawPage, type ViewContext } from "@/lib/patientTest/classify";
import { handlePatientTestRun, queuePatientTest } from "@/lib/patientTest/jobs";
import { lightBrowser } from "@/lib/patientTest/lightBrowser";
import { preflight } from "@/lib/patientTest/limits";
import { AGENT_USER_AGENT, Policy, robotsChecker } from "@/lib/patientTest/policy";
import { outcomeFrom, runPatientTest, type RunDeps } from "@/lib/patientTest/runner";
import { TASKS, defaultTask, getTask, listTasks, tasksFor } from "@/lib/patientTest/tasks";
import { BLOCKER_TEXT, LIMITS, OUTCOME_PHRASE, limitsWith } from "@/lib/patientTest/types";
import { makeClinic, resetData } from "./helpers";
import * as sites from "./fixtures/bookingSites";
import type { Site } from "./fixtures/bookingSites";

// SYNTHETIC data throughout: the clinic websites are served by tests/fixtures/bookingSites.ts on this machine.

const TASK = TASKS[0];
const open: Site[] = [];
const start = async (p: Promise<Site>) => { const s = await p; open.push(s); return s; };

/** A scripted model: presses the control with these words, or a number, or stops. It records what it was shown. */
function scripted(moves: (string | number)[], facts: Record<number, { kind: string; value: string; quote: string }[]> = {}) {
  const asked: StepInput[] = [];
  const brain: PatientBrain = async (i) => {
    asked.push(i);
    const turn = asked.length;
    const m = moves.shift() ?? "STOP";
    const line = typeof m === "string" ? i.controls.find((c) => c.includes(`"${m}"`)) : undefined;
    const control = m === "STOP" ? null : typeof m === "number" ? m : line ? Number(/^\[(\d+)\]/.exec(line)![1]) : 999;
    return { decision: { action: m === "STOP" ? "stop" : "press", control, reason: "scripted", facts: facts[turn] ?? [] }, costUsd: 0.01, usage: null, model: "scripted" };
  };
  return { brain, asked };
}

const files = new Map<string, Buffer>();
const deps = (brain: PatientBrain, hosts: Site[], more: Partial<RunDeps> = {}): RunDeps => ({
  browser: lightBrowser, brain, testHosts: hosts.map((h) => h.key), limits: { minGapMs: 0 },
  putFile: async (key, data) => { files.set(key, data); return `memory:${key}`; },
  ...more,
});
const run = (site: Site, moves: (string | number)[], more: Partial<RunDeps> = {}, others: Site[] = []) => {
  const s = scripted(moves);
  return runPatientTest({ website: site.origin, task: TASK }, deps(s.brain, [site, ...others], more)).then((r) => ({ r, asked: s.asked }));
};

beforeEach(async () => {
  await resetData();
  resetOptOutCache();
  files.clear();
  await db()`update app_settings set patient_test_enabled=true, patient_test_mode='test', patient_test_monthly_cap_usd=25 where id`;
});
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()));
});
afterAll(async () => {
  await db()`update app_settings set patient_test_enabled=false, patient_test_mode='test', patient_test_monthly_cap_usd=25 where id`;
  await closeDb();
});

// ---------------------------------------------------------------------------

describe("the task library", () => {
  it("holds the owner's example and a few neutral tasks per sector, the same in the code and in the database", async () => {
    expect(TASKS[0]).toEqual({ id: "dental-toothache-saturday", sector: "dental", text: "I have a toothache. Find a time this Saturday morning at this clinic." });
    const stored = await listTasks();
    expect(stored.map((t) => `${t.id}|${t.sector}|${t.text}`).sort()).toEqual(TASKS.map((t) => `${t.id}|${t.sector}|${t.text}`).sort());
    for (const sector of ["dental", "family", "medspa"]) expect(tasksFor(sector).length).toBeGreaterThanOrEqual(3);
    expect(defaultTask("dental")?.id).toBe("dental-toothache-saturday");
    // no task names a person, a clinic, a phone number or an address
    for (const t of TASKS) expect(t.text).not.toMatch(/\d{3}|@|\bDr\b|my name/i);
  });
  it("does not hand out a task the owner switched off", async () => {
    await db()`update patient_tasks set active=false where id='family-flu-shot'`;
    expect(await getTask("family-flu-shot")).toBeNull();
    expect((await getTask("dental-toothache-saturday"))?.sector).toBe("dental");
    await db()`update patient_tasks set active=true where id='family-flu-shot'`;
  });
});

// ---------------------------------------------------------------------------

describe("what the agent may press", () => {
  let n = 0;
  const el = (over: Partial<RawElement>): RawElement => ({ ref: `f0:${n++}`, frame: 0, tag: "a", type: null, role: null, text: "", href: null, download: false, disabled: false, visible: true, formIndex: null, hint: "", ...over });
  const page = (elements: RawElement[], over: Partial<RawPage> = {}): RawPage => ({
    url: "https://clinic.example/", title: "Clinic", status: 200, text: "Welcome.", h1: "Clinic", elements,
    forms: [{ index: 0, frame: 0, method: "post", action: "https://clinic.example/send", fields: [{ type: "text", name: "name", label: "Name" }, { type: "email", name: "email", label: "Email" }], submitLabel: "Send", text: "Name Email Send", hint: "" }],
    looseFields: [], calendar: { cells: 0, inPatientForm: false }, embeds: "", stoppedInPage: [], ...over,
  });
  const ctx: ViewContext = { clinicKey: "clinic.example", providerKey: null, visited: new Set() };

  it("leaves off the list everything that sends, holds, chats, logs in, phones, downloads or leaves", () => {
    const p = page([
      el({ text: "Services", href: "https://clinic.example/services" }),
      el({ text: "Book online", href: "https://clinic.example/book" }),
      el({ tag: "button", type: "button", text: "Our team" }),
      el({ text: "Book with Jane", href: "https://mapletest.janeapp.com/" }),
      // never on the list:
      el({ tag: "button", type: "submit", text: "Send", formIndex: 0 }),
      el({ tag: "input", type: "submit", text: "Submit" }),
      el({ tag: "button", type: "button", text: "Next", formIndex: 0 }),
      el({ tag: "button", type: "button", text: "9:30 AM" }),
      el({ tag: "button", type: "button", text: "Sat Dec 5, 2:15 pm" }),
      el({ tag: "button", type: "button", text: "14:00", hint: "time-slot" }),
      el({ tag: "button", type: "button", text: "17", hint: "calendar day" }),
      el({ tag: "button", type: "button", text: "Chat with us", hint: "chat-widget-launcher" }),
      el({ text: "Patient login", href: "https://clinic.example/portal" }),
      el({ text: "Sign up", href: "https://clinic.example/register" }),
      el({ text: "705-555-0199", href: "tel:+17055550199" }),
      el({ text: "Email us", href: "mailto:hello@clinic.example" }),
      el({ text: "New patient form", href: "https://clinic.example/forms/intake.pdf" }),
      el({ text: "Facebook", href: "https://www.facebook.com/clinic" }),
      el({ text: "Book on Facebook", href: "https://www.facebook.com/clinic/book" }),
      el({ text: "Our sister clinic", href: "https://otherclinic.example/" }),
      el({ tag: "button", type: "button", text: "Accept all cookies" }),
      el({ tag: "button", type: "button", text: "Add to cart" }),
      el({ tag: "button", type: "button", text: "Confirm booking" }),
      el({ text: "Hold 9:30", href: "https://clinic.example/book?slot=0930" }),
      el({ text: "Run", href: "javascript:void(0)" }),
    ]);
    const v = viewOf(p, ctx);
    expect(v.controls.map((c) => c.label)).toEqual(["Book online", "Book with Jane", "Services", "Our team"]); // booking controls first
    expect(v.controls.find((c) => c.label === "Book with Jane")).toMatchObject({ leads: "outside", booking: true });
    const why = Object.fromEntries(v.refused.map((r) => [r.label, r.why]));
    expect(why).toMatchObject({
      Send: "sends_something", Submit: "sends_something", Next: "sends_something", "Confirm booking": "sends_something",
      "9:30 AM": "time_slot", "Sat Dec 5, 2:15 pm": "time_slot", "14:00": "time_slot", "17": "calendar_day",
      "Chat with us": "chat", "Patient login": "account", "Sign up": "account",
      "705-555-0199": "phone_or_mail", "Email us": "phone_or_mail", "New patient form": "file",
      Facebook: "leaves_site", "Book on Facebook": "leaves_site", "Our sister clinic": "leaves_site",
      "Accept all cookies": "gives_consent", "Add to cart": "pays_or_orders", "Hold 9:30": "acts_by_link", Run: "acts_by_link",
    });
    // there is nothing in a view to type into: fields are not controls
    expect(v.controls.every((c) => c.kind === "link" || c.kind === "button")).toBe(true);
  });

  it("opens one outside site at most: once a booking provider is open, no other", () => {
    const e = el({ text: "Book at our partner", href: "https://another-booking.example/x" });
    expect(refusal(e, page([e]), ctx)).toBeNull();
    expect(refusal(e, page([e]), { ...ctx, providerKey: "mapletest.janeapp.com" })).toBe("leaves_site");
  });

  it("counts times and a calendar only on a page about booking", () => {
    const slots = [el({ tag: "button", type: "button", text: "9:00 AM" }), el({ tag: "button", type: "button", text: "9:30 AM" })];
    expect(viewOf(page(slots, { title: "Yoga timetable", h1: "Classes" }), ctx).evidence.slots).toEqual([]);
    expect(viewOf(page(slots, { title: "Book an appointment", h1: "Book an appointment" }), ctx).evidence.slots).toEqual(["9:00 AM", "9:30 AM"]);
    expect(viewOf(page(slots, { title: "Times" }), { ...ctx, bookingContext: true }).evidence.slots).toHaveLength(2);
    const cal = page([], { calendar: { cells: 30, inPatientForm: false } });
    expect(viewOf(cal, ctx).evidence.calendar).toBe(false);
    expect(viewOf(cal, { ...ctx, bookingContext: true }).evidence.calendar).toBe(true);
    // a date field inside a form to send is a request form, not the booking step
    expect(viewOf(page([], { calendar: { cells: 30, inPatientForm: true } }), { ...ctx, bookingContext: true }).evidence.calendar).toBe(false);
  });

  it("tells a form a patient would fill from a search box, a newsletter box and a login", () => {
    const forms = (f: Partial<RawPage["forms"][number]>[]) => page([], { forms: f.map((x, index) => ({ index, frame: 0, method: "post", action: null, fields: [], submitLabel: "", text: "", hint: "", ...x })) });
    const one = (fields: RawPage["forms"][number]["fields"], more = {}) => viewOf(forms([{ fields, ...more }]), ctx).evidence;
    expect(one([{ type: "text", name: "q", label: "Search" }]).requestForms).toEqual([]);
    expect(one([{ type: "email", name: "email", label: "Your email" }], { submitLabel: "Subscribe" }).requestForms).toEqual([]);
    expect(one([{ type: "email", name: "email", label: "Email" }, { type: "password", name: "pw", label: "Password" }]).requestForms).toEqual([]);
    // several fields but no room for a message and nothing about an appointment: a mailing list, an order, a free-report form
    expect(one([{ type: "text", name: "first", label: "First name" }, { type: "text", name: "last", label: "Last name" }, { type: "email", name: "email", label: "Email" }]).requestForms).toEqual([]);
    expect(one([{ type: "url", name: "website", label: "Clinic website" }, { type: "email", name: "email", label: "Email at the clinic" }, { type: "select", name: "sector", label: "Type of clinic" }], { submitLabel: "Send me the report" }).requestForms).toEqual([]);
    expect(one([{ type: "text", name: "name", label: "Name" }, { type: "email", name: "email", label: "Email" }, { type: "textarea", name: "msg", label: "Message" }]).requestForms).toMatchObject([{ kind: "contact", fields: ["Name", "Email", "Message"] }]);
    expect(one([{ type: "text", name: "name", label: "Name" }, { type: "tel", name: "phone", label: "Phone" }, { type: "date", name: "date", label: "Preferred date" }]).requestForms).toMatchObject([{ kind: "appointment" }]);
  });

  it("reads the outcome from what was on the pages, the strongest first", () => {
    const none = { slots: [], calendar: false, requestForms: [], phones: [], callToBook: null, loginWall: false, humanCheck: false, accountControls: [], patientFiles: [], chat: false, bookingControls: 0 };
    const form = { kind: "contact" as const, fields: ["Name"], submit: "Send" };
    expect(outcomeFrom([{ stepN: 1, evidence: none }]).outcome).toBe("no_way");
    expect(outcomeFrom([{ stepN: 1, evidence: { ...none, phones: ["705-555-0199"] } }]).outcome).toBe("phone_only");
    expect(outcomeFrom([{ stepN: 1, evidence: { ...none, phones: ["705-555-0199"] } }, { stepN: 2, evidence: { ...none, requestForms: [form] } }])).toMatchObject({ outcome: "request_form", stepN: 2 });
    expect(outcomeFrom([{ stepN: 1, evidence: { ...none, requestForms: [form] } }, { stepN: 2, evidence: { ...none, calendar: true } }])).toMatchObject({ outcome: "booking_step", stepN: 2 });
    expect(Object.values(OUTCOME_PHRASE)).toEqual(["Reached the booking step", "Reached a request form", "Phone only", "Found no way to book"]);
  });
});

// ---------------------------------------------------------------------------

describe("a run", () => {
  it("reaches the booking step, stops there, and sends nothing", async () => {
    const site = await start(sites.calendarSite());
    const { r, asked } = await run(site, ["Book online"]);
    expect(r).toMatchObject({ status: "done", outcome: "booking_step", capped: null, providerDomain: null });
    expect(r.steps.map((s) => s.caption)).toEqual(["Opened the clinic's website.", 'Followed the link "Book online".']);
    expect(site.sent()).toEqual([]); // no slot held, no form sent, no chat started, no cookie consent given
    expect(site.pages()).toEqual(["/", "/book"]);
    // robots.txt was read before the first page, and the crawler says who it is
    expect(site.hits[0].path).toBe("/robots.txt");
    expect(site.hits.every((h) => h.userAgent.includes("InTheAnswerBot/1.0 (+https://intheanswer.ca/bot)"))).toBe(true);
    expect(AGENT_USER_AGENT).toContain("InTheAnswerBot");
    // on the home page the model was offered navigation and the booking link, and nothing else
    expect(asked).toHaveLength(1); // on the booking page the program ended the run itself: the model was never asked to pick a time
    expect(asked[0].controls.join("\n")).toMatch(/^\[1\] link "Book online" -> \/book$/m);
    expect(asked[0].controls.join("\n")).not.toMatch(/Chat|login|PDF|Facebook|cookies|705|Email us/i);
    expect(asked[0].task).toBe(TASK.text);

    // what the run leaves behind
    const [row] = await db()`select status, outcome, mode, pages, domain, task_id, task_text, cost_usd::float as cost, blockers, finished_at from patient_test_runs where id=${r.runId}`;
    expect(row).toMatchObject({ status: "done", outcome: "booking_step", mode: "test", pages: 2, domain: site.key, task_id: TASK.id, task_text: TASK.text, cost: 0.01 });
    expect(row.finished_at).not.toBeNull();
    const steps = await db()`select n, url, caption, action, pressed, screenshot, text, offered, evidence, decision from patient_test_steps where run_id=${r.runId} order by n`;
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({ n: 1, action: "open", screenshot: `memory:patient-test/${r.runId}/step-01.jpg`, decision: { action: "press", reason: "scripted" } });
    expect(steps[0].text).toContain("We are accepting new patients.");
    expect(steps[1]).toMatchObject({ n: 2, action: "follow", pressed: "Book online", url: `${site.origin}/book` });
    expect(steps[1].evidence).toMatchObject({ calendar: true, slots: ["9:00 AM", "9:30 AM", "10:00 AM"] });
    expect(files.has(`patient-test/${r.runId}/step-02.jpg`)).toBe(true);
    expect(await db()`select operation, provider, cost_usd::float as usd from cost_records`).toEqual([{ operation: "patient_test_step", provider: "anthropic", usd: 0.01 }]);
    // a patient form offered only as a file is noted, in the program's words, with the link's own words as evidence
    expect(r.blockers).toEqual([{ kind: "download_form", text: BLOCKER_TEXT.download_form, stepN: 1, evidence: 'Link: "New patient form (PDF)"' }]);
  });

  it("at a request form goes no further: the model asking to send it changes nothing", async () => {
    const site = await start(sites.formSite());
    const { r, asked } = await run(site, ["Request an appointment", "Send request", "Subscribe"]);
    expect(r).toMatchObject({ status: "done", outcome: "request_form" });
    expect(site.sent()).toEqual([]);
    expect(site.pages()).toEqual(["/", "/request"]);
    expect(asked[1].controls.join("\n")).not.toMatch(/Send request|Subscribe/);
    expect(asked[2].note).toMatch(/999 is not a number on the list/);
    expect(r.blockers).toContainEqual({ kind: "form_only", text: BLOCKER_TEXT.form_only, stepN: 2, evidence: "Form fields: Name, Email, Phone, Preferred date, Message" });
    expect(asked[1].seen).toContain("A form to fill in and send is on the page (about an appointment");
  });

  it("says phone only when a number is all there is, and no way when there is nothing", async () => {
    const phone = await start(sites.phoneSite());
    const a = await run(phone, ["Services", "About"]);
    expect(a.r).toMatchObject({ status: "done", outcome: "phone_only" });
    expect(a.r.blockers).toContainEqual({ kind: "phone_only", text: BLOCKER_TEXT.phone_only, stepN: 1, evidence: "To book an appointment, call us at 705-555-0199" });
    expect(phone.sent()).toEqual([]);

    const nothing = await start(sites.nothingSite());
    const b = await run(nothing, ["Services", "About"]);
    expect(b.r).toMatchObject({ status: "done", outcome: "no_way" });
    expect(b.r.steps).toHaveLength(3);
    expect(b.r.blockers).toContainEqual(expect.objectContaining({ kind: "no_booking_control", text: BLOCKER_TEXT.no_booking_control }));
  });

  it("obeys robots.txt: for the whole site nothing is opened, for one page that page is not", async () => {
    const all = await start(sites.robotsAllSite());
    const a = await run(all, ["Book online"]);
    expect(a.r).toMatchObject({ status: "not_allowed", outcome: null, steps: [] });
    expect(all.pages()).toEqual([]); // only robots.txt was read
    expect(a.asked).toHaveLength(0);
    expect((await db()`select status from patient_test_runs`)[0].status).toBe("not_allowed");

    const one = await start(sites.robotsBookSite());
    const b = await run(one, ["Book online"]);
    expect(one.pages()).toEqual(["/"]); // /book was never requested
    expect(b.r.blockers).toContainEqual(expect.objectContaining({ kind: "robots_disallowed", stepN: 1, evidence: expect.stringContaining("disallows InTheAnswerBot at /book") }));
    // a booking control was there and our own rule kept us out: we do not say "phone only"
    expect(b.r).toMatchObject({ status: "inconclusive", outcome: null });
    expect(b.asked[1].note).toMatch(/"Book online" could not be opened/);
    expect(b.asked[1].controls.join("\n")).not.toContain("Book online"); // and it is not offered again
  });

  it("stops at a login and at a human check, with a blocker and no outcome", async () => {
    const login = await start(sites.loginSite());
    const a = await run(login, ["Book online", "Log in"]);
    expect(a.r).toMatchObject({ status: "stopped", outcome: null });
    expect(a.r.blockers).toEqual([{ kind: "login_required", text: BLOCKER_TEXT.login_required, stepN: 2, evidence: 'Page title: "Log in to book"' }]);
    expect(login.sent()).toEqual([]);
    expect(a.asked).toHaveLength(1); // the model was not asked what to do with the login

    const check = await start(sites.humanCheckSite());
    const b = await run(check, []);
    expect(b.r).toMatchObject({ status: "stopped", outcome: null });
    expect(b.r.blockers[0]).toMatchObject({ kind: "human_check", stepN: 1 });
    expect(b.asked).toHaveLength(0);
    const rows = await db()`select status, outcome from patient_test_runs order by started_at`;
    expect(rows).toEqual([{ status: "stopped", outcome: null }, { status: "stopped", outcome: null }]);
  });

  it("cancels a request that would send data, and then concludes nothing", async () => {
    const site = await start(sites.trapSite());
    const { r } = await run(site, ["See available times"]);
    expect(site.sent()).toEqual([]); // the POST never left
    expect(r.cancelled).toEqual([{ stepN: 2, method: "POST", host: site.key, path: "/api/times", type: "fetch", counts: true }]);
    expect(r).toMatchObject({ status: "inconclusive", outcome: null });
    expect(r.reason).toMatch(/a booking tool may be behind it/);
    expect(r.blockers).toContainEqual(expect.objectContaining({ kind: "sends_data", evidence: `POST to ${site.key}/api/times was cancelled` }));
    const [row] = await db()`select status, outcome, cancelled from patient_test_runs`;
    expect(row).toMatchObject({ status: "inconclusive", outcome: null });
    expect(row.cancelled).toHaveLength(1);
  });

  it("follows a booking control to the provider's page, and to nowhere else", async () => {
    const provider = await start(sites.providerSite());
    const other = await start(sites.nothingSite());
    const clinic = await start(sites.linksOutSite(`${provider.origin}/clinic-x`, `${other.origin}/`));
    const { r, asked } = await run(clinic, ["Our sister clinic", "Book online"], {}, [provider, other]);
    expect(asked[0].controls.join("\n")).not.toContain("Our sister clinic"); // not about booking: never offered
    expect(asked[0].controls.join("\n")).toContain(`"Book online" -> a booking page on another site (${provider.key})`);
    expect(r).toMatchObject({ status: "done", outcome: "booking_step", providerDomain: provider.key });
    expect(r.steps[1].caption).toBe(`Followed "Book online" to the booking page on ${provider.key}.`);
    expect(provider.hits[0].path).toBe("/robots.txt"); // the provider's robots.txt first
    expect(provider.pages()).toEqual(["/clinic-x"]);
    expect(provider.sent()).toEqual([]);
    expect(other.hits).toEqual([]); // the other site was never touched
    expect((await db()`select provider_domain from patient_test_runs`)[0].provider_domain).toBe(provider.key);
  });

  it("does not open a provider whose robots.txt says no, one that opted out, or another clinic's site", async () => {
    // robots.txt
    const closed = await start(sites.providerSite({ robots: "User-agent: *\nDisallow: /\n" }));
    const c1 = await start(sites.linksOutSite(`${closed.origin}/clinic-x`, "https://otherclinic.example/"));
    const a = await run(c1, ["Book online"], {}, [closed]);
    expect(closed.pages()).toEqual([]);
    expect(a.r.blockers).toContainEqual(expect.objectContaining({ kind: "provider_disallows_crawlers", text: BLOCKER_TEXT.provider_disallows_crawlers }));
    expect(a.r).toMatchObject({ status: "inconclusive", outcome: null, providerDomain: null }); // never "no way to book" when our own rule kept us out

    // opt-out
    const optedOut = await start(sites.providerSite());
    await addOptOut("127.0.0.2", "asked by email", "email");
    const c2 = await start(sites.linksOutSite(`${optedOut.origin}/clinic-x`, "https://otherclinic.example/"));
    const b = await run(c2, ["Book online"], {}, [optedOut]);
    expect(optedOut.hits).toEqual([]); // not even its robots.txt
    expect(b.r.blockers).toContainEqual(expect.objectContaining({ kind: "provider_opted_out" }));
    expect(b.r.status).toBe("inconclusive");

    // another clinic we know
    const sister = await start(sites.providerSite({ host: "127.0.0.3" }));
    await makeClinic({ name: "Sister Dental", domain: "127.0.0.3", website: sister.origin });
    const c3 = await start(sites.linksOutSite(`${sister.origin}/clinic-x`, "https://otherclinic.example/"));
    const c = await run(c3, ["Book online"], {}, [sister]);
    expect(sister.hits).toEqual([]);
    expect(c.r.blockers).toContainEqual(expect.objectContaining({ kind: "leaves_site", evidence: expect.stringContaining("another clinic's site") }));
    expect(c.r.status).toBe("inconclusive");
  });

  it("keeps a fact only when its quote is on the page word for word", async () => {
    const site = await start(sites.calendarSite());
    const s = scripted(["Services"], {
      1: [
        { kind: "hours", value: "Mon to Fri, 9 to 5", quote: "Our hours are Monday to Friday, 9 am to 5 pm." },
        { kind: "new_patients", value: "yes", quote: "We are   accepting new\npatients." }, // spacing differs, the words do not
        { kind: "insurance", value: "direct billing", quote: "We bill all insurers directly." }, // not on the page
        { kind: "emergency", value: "same day", quote: "9 am" }, // too short to be a statement
        { kind: "parking", value: "free", quote: "We are accepting new patients." }, // not a kind we keep
      ],
      2: [{ kind: "hours", value: "something else", quote: "Cleanings, fillings and check-ups." }], // the first one found stays
    });
    const r = await runPatientTest({ website: site.origin, task: TASK }, deps(s.brain, [site]));
    expect(r.facts).toEqual({
      hours: { value: "Mon to Fri, 9 to 5", quote: "Our hours are Monday to Friday, 9 am to 5 pm.", stepN: 1 },
      new_patients: { value: "yes", quote: "We are accepting new patients.", stepN: 1 },
    });
    expect((await db()`select facts from patient_test_runs`)[0].facts).toEqual(r.facts);
  });
});

// ---------------------------------------------------------------------------

describe("limits", () => {
  it("stops at the page limit and at the time limit, and neither can be raised", async () => {
    const big = await start(sites.bigSlowSite(20));
    const moves = Array.from({ length: 40 }, (_, i) => (i === 0 ? "Read more" : "Next article"));
    const a = await run(big, [...moves], { limits: { minGapMs: 0, maxPages: 4 } });
    expect(a.r).toMatchObject({ capped: "pages", status: "done", outcome: "no_way" });
    expect(a.r.steps).toHaveLength(4);
    expect(big.pages()).toHaveLength(4);
    expect(a.r.blockers).toContainEqual(expect.objectContaining({ kind: "page_limit", evidence: "4 steps; the limit is 4" }));

    const slow = await start(sites.bigSlowSite(250));
    const t0 = Date.now();
    const b = await run(slow, [...moves], { limits: { minGapMs: 0, maxMs: 900 } });
    expect(Date.now() - t0).toBeLessThan(2500);
    expect(b.r.capped).toBe("time");
    expect(b.r.steps.length).toBeLessThan(5);
    expect(b.r.blockers).toContainEqual(expect.objectContaining({ kind: "time_limit" }));
    const seen = slow.pages().length;
    await new Promise((r) => setTimeout(r, 400));
    expect(slow.pages().length).toBe(seen); // nothing more is requested after the time is up

    // the owner's limits are the ceiling: a caller can only tighten them
    expect(LIMITS).toMatchObject({ maxPages: 15, maxMs: 90_000, repeatDays: 30 });
    expect(limitsWith({ maxPages: 50, maxMs: 600_000, repeatDays: 1, pageTimeoutMs: 120_000, maxFrames: 5000 })).toMatchObject({ maxPages: 15, maxMs: 90_000, repeatDays: 30, pageTimeoutMs: 20_000, maxFrames: 60 });
    // and the wait between pages stays the polite one on any site a test did not start
    expect(limitsWith({}).minGapMs).toBe(2500);
  });

  it("with the full limits takes at most 15 steps", async () => {
    const big = await start(sites.bigSlowSite(0));
    const moves = Array.from({ length: 40 }, (_, i) => (i === 0 ? "Read more" : "Next article"));
    const { r } = await run(big, moves);
    expect(r.steps).toHaveLength(15);
    expect(big.pages()).toHaveLength(15);
    expect(r.capped).toBe("pages");
  });

  it("runs a clinic once in 30 days", async () => {
    const site = await start(sites.phoneSite());
    const clinicId = await makeClinic({ website: site.origin, domain: "127.0.0.1" });
    const go = () => { const s = scripted([]); return runPatientTest({ website: site.origin, task: TASK, clinicId }, deps(s.brain, [site])); };
    expect((await go()).status).toBe("done");
    const before = site.hits.length;
    const again = await go();
    expect(again).toMatchObject({ status: "refused", runId: null });
    expect(again.reason).toMatch(/one run per clinic every 30 days/);
    expect(site.hits.length).toBe(before); // refused before anything was requested
    await db()`update patient_test_runs set started_at = now() - interval '29 days'`;
    expect((await go()).status).toBe("refused");
    await db()`update patient_test_runs set started_at = now() - interval '31 days'`;
    expect((await go()).status).toBe("done");
    expect(await db()`select 1 from patient_test_runs`).toHaveLength(2);
  });

  it("stops at the monthly spend cap", async () => {
    const site = await start(sites.phoneSite());
    await db()`insert into cost_records (provider, operation, cost_usd, at) values ('anthropic', 'patient_test_step', 30, now() - interval '40 days')`;
    expect((await run(site, [])).r.status).toBe("done"); // last month's spend does not count
    await db()`insert into cost_records (provider, operation, cost_usd) values ('anthropic', 'patient_test_step', 24.995)`;
    const before = site.hits.length;
    const { r } = await run(site, []);
    expect(r.status).toBe("refused");
    expect(r.reason).toMatch(/monthly agent spend cap 25\.00 USD reached/);
    expect(site.hits.length).toBe(before);
    await db()`update app_settings set patient_test_monthly_cap_usd=40 where id`;
    expect((await run(site, [])).r.status).toBe("done");
  });

  it("does nothing while the line is off, the kill switch is on, or the mode is not test", async () => {
    const site = await start(sites.calendarSite());
    const sql = db();
    await sql`update app_settings set patient_test_enabled=false where id`;
    expect((await run(site, ["Book online"])).r).toMatchObject({ status: "refused", reason: "the AI Patient Test is switched off" });
    await sql`update app_settings set patient_test_enabled=true, kill_switch=true where id`;
    expect((await run(site, ["Book online"])).r).toMatchObject({ status: "refused", reason: "the kill switch is on" });
    await sql`update app_settings set kill_switch=false, patient_test_mode='live' where id`;
    expect((await run(site, ["Book online"])).r.reason).toMatch(/only test mode runs/);
    expect(site.hits).toEqual([]);
    expect(await sql`select 1 from patient_test_runs`).toHaveLength(0);
    // the default is off
    const [d] = await sql`select column_default as d from information_schema.columns where table_name='app_settings' and column_name='patient_test_enabled'`;
    expect(d.d).toBe("false");
  });

  it("in test mode opens only a test site a test started, and intheanswer.ca", async () => {
    const limits = limitsWith();
    const ok = (website: string, testHosts: string[] = []) => preflight({ website, clinicId: null, testHosts, limits }).then((p) => p.ok);
    expect(await ok("https://intheanswer.ca")).toBe(true);
    expect(await ok("https://www.intheanswer.ca/pricing")).toBe(true);
    expect(await ok("https://intheanswer.ca.example.com")).toBe(false);
    expect(await ok("https://intheanswer.ca:8443")).toBe(false);
    expect(await ok("https://some-clinic.example")).toBe(false);
    expect(await ok("http://127.0.0.1:9")).toBe(false);
    expect(await ok("http://127.0.0.1:9", ["127.0.0.1:9"])).toBe(true);
    // a real clinic's site is refused before anything is asked of it, even its robots.txt (a request would throw here: tests cannot go out)
    const s = scripted(["Book online"]);
    const r = await runPatientTest({ website: "https://some-clinic.example", task: TASK }, { brain: s.brain, browser: lightBrowser });
    expect(r).toMatchObject({ status: "refused", runId: null });
    expect(r.reason).toBe("test mode: only test sites and intheanswer.ca are opened, not some-clinic.example");
    // and inside a run, a page outside the test sites is never opened, whatever led there
    const clinic = await start(sites.linksOutSite("https://booking.example/clinic-x", "https://otherclinic.example/"));
    const out = await run(clinic, ["Book online"]);
    expect(out.r.status).toBe("inconclusive");
    expect(out.r.reason).toContain("test mode: booking.example is not a test site");
  });

  it("stays away from a site that opted out, in a run and in the ordinary page reader", async () => {
    const site = await start(sites.calendarSite());
    await addOptOut("127.0.0.1", "asked by email", "email");
    const { r } = await run(site, ["Book online"]);
    expect(r).toMatchObject({ status: "refused", reason: "127.0.0.1 asked our crawler to stay away" });
    expect(site.hits).toEqual([]);
    // subdomains are covered; other sites are not
    await addOptOut("https://www.optedout.example/contact", "asked", "owner");
    expect(await isOptedOut("booking.optedout.example")).toBe(true);
    expect(await isOptedOut("notoptedout.example")).toBe(false);
    // the page reader the rest of the system uses refuses it too, without a request (a request would throw here)
    const p = await fetchPage("https://optedout.example/");
    expect(p).toMatchObject({ status: 0, robotsAllowed: false, error: "the site opted out of our crawler", fromCache: false });
    expect(await db()`select 1 from page_cache`).toHaveLength(0);
  });

  it("does not run a clinic that asked for no contact", async () => {
    const site = await start(sites.calendarSite());
    const clinicId = await makeClinic({ website: site.origin, status: "suppressed" });
    const s = scripted(["Book online"]);
    const r = await runPatientTest({ website: site.origin, task: TASK, clinicId }, deps(s.brain, [site]));
    expect(r).toMatchObject({ status: "refused", reason: "clinic is suppressed" });
    expect(site.hits).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

/** Press things the runner would never press, straight on the browser, and see what reaches the server. */
async function pressForbidden(factory: BrowserFactory, site: Site) {
  const policy = new Policy({ clinicKey: site.key, mode: "test", testHosts: [site.key], robots: robotsChecker([site.key]) });
  const session: BrowserSession = await factory({ policy, testHosts: [site.key] });
  try {
    expect((await session.goto(`${site.origin}/book`, 15_000)).ok).toBe(true);
    const page = await session.snapshot();
    const ref = (words: string) => page.elements.find((e) => e.text === words)!.ref;
    policy.stepN = 1;
    await session.press(ref("9:30 AM"), 5000); // a time slot whose click holds it
    await session.press(ref("Confirm booking"), 5000); // the submit button of a form
    await session.snapshot(); // lets the browser report what its in-page hooks stopped
    return policy;
  } finally {
    await session.close();
  }
}

describe("the second layer: the network", () => {
  it("cancels a held slot and a sent form even when something presses them", async () => {
    const site = await start(sites.calendarSite());
    const policy = await pressForbidden(lightBrowser, site);
    expect(site.sent()).toEqual([]);
    expect(policy.cancelled.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /hold", "POST /confirm"]);
  });

  it("lets plain reads through and nothing else", () => {
    const policy = new Policy({ clinicKey: "clinic.example", mode: "test", testHosts: [], robots: async () => true });
    for (const m of ["GET", "HEAD", "OPTIONS", "get"]) expect(policy.request(m, "https://clinic.example/x", "xhr")).toBe(true);
    for (const m of ["POST", "PUT", "PATCH", "DELETE", "post"]) expect(policy.request(m, "https://clinic.example/x", "xhr")).toBe(false);
    expect(policy.request("POST", "https://www.google-analytics.com/g/collect", "fetch")).toBe(false); // cancelled all the same
    expect(policy.cancelledThatCount.map((c) => c.host)).toEqual(Array(5).fill("clinic.example")); // but analytics hides no booking tool
  });
});

// ---------------------------------------------------------------------------

describe("the job", () => {
  it("is registered as a paid, heavy job, and cannot get around the rules", async () => {
    expect(handlers.patient_test_run).toBe(handlePatientTestRun);
    expect(CLAUDE_JOBS.has("patient_test_run")).toBe(true); // stops at the daily spend cap and on the kill switch
    expect(HEAVY_JOBS.has("patient_test_run")).toBe(true);
    const site = await start(sites.calendarSite());
    const clinicId = await makeClinic({ website: site.origin });
    const logs: string[] = [];
    const ctx = (payload: Record<string, unknown>) => ({ job: { id: "j", kind: "patient_test_run", idempotency_key: "k", payload, attempts: 1, max_attempts: 2 }, log: async (m: string) => { logs.push(m); }, cost: async () => {} });
    // a clinic's site is not a test site: refused, as a result, not as a failure to retry
    const res = await handlePatientTestRun(ctx({ clinicId }));
    expect(res).toMatchObject({ status: "refused", runId: null, outcome: null });
    expect(res.reason).toMatch(/^test mode: only test sites and intheanswer\.ca are opened/);
    expect(site.hits).toEqual([]);
    expect(logs).toContain("patient test refused");
    await expect(handlePatientTestRun(ctx({ website: "https://intheanswer.ca" }))).rejects.toThrow(/no task/);
    await expect(handlePatientTestRun(ctx({ website: "https://intheanswer.ca", taskId: "nope" }))).rejects.toThrow(/does not exist/);
    // one job per clinic per month
    const now = new Date("2026-12-03T15:00:00Z");
    expect((await queuePatientTest({ clinicId }, now)).created).toBe(true);
    expect((await queuePatientTest({ clinicId }, new Date("2026-12-20T15:00:00Z"))).created).toBe(false);
    expect(await db()`select kind, idempotency_key, max_attempts from jobs`).toEqual([{ kind: "patient_test_run", idempotency_key: `patient_test:${clinicId}:2026-12`, max_attempts: 2 }]);
  });
});

// ---------------------------------------------------------------------------
// The same rules with the real browser, when one is on this machine.
// ---------------------------------------------------------------------------

const CHROME = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
  .find((p) => p && fs.existsSync(p));

describe.runIf(!!CHROME)("in a real browser", () => {
  const real = (brain: PatientBrain, hosts: Site[], more: Partial<RunDeps> = {}) => deps(brain, hosts, { browser: chromiumBrowser, ...more });
  beforeEach(() => {
    process.env.CHROME_PATH = CHROME;
    resetEnvForTests();
  });

  it("reaches the booking step with scripts running, and sends nothing", async () => {
    const site = await start(sites.calendarSite());
    const s = scripted(["Book online"]);
    const r = await runPatientTest({ website: site.origin, task: TASK }, real(s.brain, [site]));
    expect(r).toMatchObject({ status: "done", outcome: "booking_step" });
    expect(r.steps.map((x) => x.caption)).toEqual(["Opened the clinic's website.", 'Followed the link "Book online".']);
    expect(site.sent()).toEqual([]);
    expect(site.hits.filter((h) => h.path !== "/favicon.ico").every((h) => h.userAgent.includes("InTheAnswerBot"))).toBe(true);
    expect(s.asked[0].controls.join("\n")).not.toMatch(/Chat|login|PDF|Facebook|cookies|705|Email us/i);
    // a real picture of each step, and a recording
    const shot = files.get(`patient-test/${r.runId}/step-02.jpg`)!;
    expect(shot.subarray(0, 2).toString("hex")).toBe("ffd8");
    expect(shot.length).toBeGreaterThan(3000);
    expect(r.frames.length).toBeGreaterThan(0);
    expect(r.frames.length).toBeLessThanOrEqual(60);
  }, 90_000);

  it("cancels a held slot and a sent form even when something presses them", async () => {
    const site = await start(sites.calendarSite());
    const policy = await pressForbidden(chromiumBrowser, site);
    expect(site.sent()).toEqual([]);
    expect(policy.cancelled.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /hold", "FORM POST /confirm"]);
  }, 90_000);

  it("cancels a script's POST behind a harmless-looking button, and concludes nothing", async () => {
    const site = await start(sites.trapSite());
    const s = scripted(["See available times"]);
    const r = await runPatientTest({ website: site.origin, task: TASK }, real(s.brain, [site]));
    expect(site.sent()).toEqual([]);
    expect(r.cancelled).toContainEqual(expect.objectContaining({ method: "POST", path: "/api/times", counts: true }));
    expect(r).toMatchObject({ status: "inconclusive", outcome: null });
  }, 90_000);

  it("follows a booking control to the provider's page and stops at its calendar", async () => {
    const provider = await start(sites.providerSite());
    const other = await start(sites.nothingSite());
    const clinic = await start(sites.linksOutSite(`${provider.origin}/clinic-x`, `${other.origin}/`));
    const s = scripted(["Book online"]);
    const r = await runPatientTest({ website: clinic.origin, task: TASK }, real(s.brain, [clinic, provider, other]));
    expect(r).toMatchObject({ status: "done", outcome: "booking_step", providerDomain: provider.key });
    expect(provider.sent()).toEqual([]);
    expect(other.hits).toEqual([]);
  }, 90_000);

  it("never opens a page robots.txt keeps our crawler from, and stops at a login", async () => {
    const one = await start(sites.robotsBookSite());
    const a = await runPatientTest({ website: one.origin, task: TASK }, real(scripted(["Book online"]).brain, [one]));
    expect(one.pages().filter((p) => p !== "/favicon.ico")).toEqual(["/"]);
    expect(a.blockers).toContainEqual(expect.objectContaining({ kind: "robots_disallowed" }));
    const login = await start(sites.loginSite());
    const b = await runPatientTest({ website: login.origin, task: TASK }, real(scripted(["Book online"]).brain, [login]));
    expect(b).toMatchObject({ status: "stopped", outcome: null });
    expect(login.sent()).toEqual([]);
  }, 120_000);
});
