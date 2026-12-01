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
import { refusal, viewOf, type Evidence, type RawElement, type RawField, type RawPage, type ViewContext } from "@/lib/patientTest/classify";
import { episodeCounts, notTestedLine } from "@/lib/patientTest/episodes";
import { handlePatientTestRun, queuePatientTest } from "@/lib/patientTest/jobs";
import { lightBrowser } from "@/lib/patientTest/lightBrowser";
import { preflight } from "@/lib/patientTest/limits";
import { AGENT_USER_AGENT, Policy, robotsChecker } from "@/lib/patientTest/policy";
import { outcomeFrom, runPatientTest, type RunDeps } from "@/lib/patientTest/runner";
import { couldNotCompleteLine, latestRun, patientTestOutreachAllowed, plainReason } from "@/lib/patientTest/status";
import { TASKS, defaultTask, getTask, listTasks, tasksFor } from "@/lib/patientTest/tasks";
import { BLOCKER_TEXT, INCONCLUSIVE_REASON, LIMITS, OUTCOMES, OUTCOME_PHRASE, REASON_KINDS, limitsWith, outcomeText } from "@/lib/patientTest/types";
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
const captions = (r: { steps: { caption: string; chosenBy: string }[] }) => r.steps.map((s) => `${s.chosenBy}: ${s.caption}`);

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

describe("the words", () => {
  it("has the owner's five outcomes, in order, and says how far it looked when it found nothing", () => {
    expect(OUTCOMES).toEqual(["booking_step", "request_form", "needs_login", "phone_or_contact", "no_way"]);
    expect(OUTCOMES.map((o) => OUTCOME_PHRASE[o])).toEqual(["Reached the booking step", "Reached a request form", "Booking needs a login", "Phone or contact form only", "Found no way to book"]);
    expect(outcomeText("no_way", 6)).toBe("Found no way to book within 6 pages");
    expect(outcomeText("no_way", 1)).toBe("Found no way to book within 1 page");
    expect(outcomeText("needs_login", 6)).toBe("Booking needs a login");
  });
  it("gives every inconclusive run a reason, and the clinic's page one plain line", () => {
    expect(REASON_KINDS).toEqual(["bot_check", "site_error", "timeout", "ran_out_of_time", "sends_data", "blocked_link", "model"]);
    expect(INCONCLUSIVE_REASON.bot_check).toBe("stopped by a bot check");
    expect(INCONCLUSIVE_REASON.ran_out_of_time).toBe("ran out of time");
    const on = new Date("2026-11-30T15:00:00Z");
    expect(couldNotCompleteLine({ status: "inconclusive", reasonKind: "bot_check", startedAt: on })).toBe("We could not complete the booking test on 30 November 2026: stopped by a bot check.");
    expect(couldNotCompleteLine({ status: "inconclusive", reasonKind: "ran_out_of_time", startedAt: on })).toBe("We could not complete the booking test on 30 November 2026: ran out of time.");
    expect(couldNotCompleteLine({ status: "not_allowed", reasonKind: null, startedAt: on })).toBe("We could not complete the booking test on 30 November 2026: the site's robots.txt does not allow our crawler.");
    expect(couldNotCompleteLine({ status: "failed", reasonKind: null, startedAt: on })).toBe("We could not complete the booking test on 30 November 2026: an error on our side.");
    expect(couldNotCompleteLine({ status: "done", reasonKind: null, startedAt: on })).toBeNull(); // a conclusive run has a clip, not this line
    // the date is the Toronto day, not the UTC one
    expect(couldNotCompleteLine({ status: "inconclusive", reasonKind: "timeout", startedAt: new Date("2026-12-01T03:30:00Z") })).toMatch(/on 30 November 2026: the site took too long to answer\.$/);
    for (const k of REASON_KINDS) expect(plainReason({ status: "inconclusive", reasonKind: k })).toBe(INCONCLUSIVE_REASON[k]);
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

  it("leaves off the list everything that sends, holds, chats, signs in, phones, downloads or leaves", () => {
    const p = page([
      el({ text: "Services", href: "https://clinic.example/services" }),
      el({ text: "Book online", href: "https://clinic.example/book" }),
      el({ tag: "button", type: "button", text: "Our team" }),
      el({ text: "Book with Jane", href: "https://mapletest.janeapp.com/" }),
      el({ text: "Contact", href: "https://clinic.example/contact" }),
      // the patients' own door may be opened, to look
      el({ text: "Patient portal", href: "https://clinic.example/portal/login" }),
      el({ text: "My account", href: "https://clinic.example/account" }),
      // never on the list:
      el({ tag: "button", type: "submit", text: "Send", formIndex: 0 }),
      el({ tag: "input", type: "submit", text: "Submit" }),
      el({ tag: "button", type: "button", text: "Next", formIndex: 0 }),
      el({ tag: "button", type: "button", text: "9:30 AM" }),
      el({ tag: "button", type: "button", text: "Sat Dec 5, 2:15 pm" }),
      el({ tag: "button", type: "button", text: "14:00", hint: "time-slot" }),
      el({ tag: "button", type: "button", text: "17", hint: "calendar day" }),
      el({ tag: "button", type: "button", text: "Chat with us", hint: "chat-widget-launcher" }),
      el({ text: "Log in", href: "https://clinic.example/login" }),
      el({ tag: "button", type: "button", text: "Sign in" }),
      el({ text: "Sign up", href: "https://clinic.example/register" }),
      el({ text: "Create an account", href: "https://clinic.example/new" }),
      el({ text: "Staff portal", href: "https://clinic.example/staff" }),
      el({ text: "Staff login", href: "https://clinic.example/staff/login" }),
      el({ text: "Log in to book", href: "https://clinic.example/login?next=book" }),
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
    expect(v.controls.map((c) => c.label)).toEqual(["Book online", "Book with Jane", "Patient portal", "My account", "Services", "Our team", "Contact"]); // booking and the portal first
    expect(v.controls.find((c) => c.label === "Book with Jane")).toMatchObject({ leads: "outside", booking: true, must: "booking" });
    // what every run must check: booking, the portal, the contact page
    expect(Object.fromEntries(v.all.map((c) => [c.label, c.must]))).toEqual({ "Book online": "booking", "Book with Jane": "booking", "Patient portal": "portal", "My account": "portal", Services: null, "Our team": null, Contact: "contact" });
    const why = Object.fromEntries(v.refused.map((r) => [r.label, r.why]));
    expect(why).toMatchObject({
      Send: "sends_something", Submit: "sends_something", Next: "sends_something", "Confirm booking": "sends_something",
      "9:30 AM": "time_slot", "Sat Dec 5, 2:15 pm": "time_slot", "14:00": "time_slot", "17": "calendar_day",
      "Chat with us": "chat", "Log in": "account", "Sign in": "account", "Sign up": "account", "Create an account": "account",
      "Staff portal": "account", "Staff login": "account", "Log in to book": "account",
      "705-555-0199": "phone_or_mail", "Email us": "phone_or_mail", "New patient form": "file",
      Facebook: "leaves_site", "Book on Facebook": "leaves_site", "Our sister clinic": "leaves_site",
      "Accept all cookies": "gives_consent", "Add to cart": "pays_or_orders", "Hold 9:30": "acts_by_link", Run: "acts_by_link",
    });
    // a sign-in control that names booking is evidence that booking needs a login; a booking control we never open is noted
    expect(v.evidence.loginToBook).toEqual(["Log in to book"]);
    expect(v.evidence.refusedBooking).toEqual(["Book on Facebook"]);
    expect(v.evidence.emails).toEqual(["hello@clinic.example"]);
    // there is nothing in a view to type into: fields are not controls
    expect(v.all.every((c) => c.kind === "link" || c.kind === "button")).toBe(true);
  });

  it("reads the whole page for what must be checked, not only the list the model is shown", () => {
    const many = Array.from({ length: 80 }, (_, i) => el({ text: `Article ${i}`, href: `https://clinic.example/a/${i}` }));
    const v = viewOf(page([...many, el({ text: "Contact us", href: "https://clinic.example/contact" }), el({ text: "New patients", href: "https://clinic.example/new" })]), ctx);
    expect(v.controls).toHaveLength(60);
    expect(v.all).toHaveLength(82);
    expect(v.all.filter((c) => c.must).map((c) => `${c.label}:${c.must}`)).toEqual(["New patients:booking", "Contact us:contact"]);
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

  it("calls a form a request form only when it names appointments or booking, or asks for a date, a time or a service", () => {
    const form = (fields: RawField[], more: Partial<RawPage["forms"][number]> = {}, h1 = "Clinic") =>
      viewOf(page([], { h1, forms: [{ index: 0, frame: 0, method: "post", action: null, fields, submitLabel: "Send", text: "", hint: "", ...more }] }), ctx).evidence;
    const name = { type: "text", name: "name", label: "Name" }, email = { type: "email", name: "email", label: "Email" }, message = { type: "textarea", name: "msg", label: "Message" };
    const neither = { requestForms: [], contactForms: [] };
    // not a patient's form at all
    expect(form([{ type: "text", name: "q", label: "Search" }])).toMatchObject(neither);
    expect(form([email], { submitLabel: "Subscribe" })).toMatchObject(neither);
    expect(form([email, { type: "password", name: "pw", label: "Password" }])).toMatchObject(neither);
    expect(form([{ type: "text", name: "first", label: "First name" }, { type: "text", name: "last", label: "Last name" }, email])).toMatchObject(neither);
    expect(form([{ type: "url", name: "website", label: "Clinic website" }, email, { type: "select", name: "sector", label: "Type of clinic" }], { submitLabel: "Send me the report" })).toMatchObject(neither);
    // a general contact form is not a request form
    expect(form([name, email, message])).toMatchObject({ requestForms: [], contactForms: [{ fields: ["Name", "Email", "Message"] }] });
    expect(form([name, email, { type: "date", name: "dob", label: "Date of birth" }, message])).toMatchObject({ requestForms: [], contactForms: [{}] });
    // it names appointments or booking: in its heading, a label, its button, or a choice of subject
    for (const e of [
      form([name, email, message], { heading: "Request an appointment" }),
      form([name, email, message], {}, "Book a visit"),
      form([name, email, message], { submitLabel: "Book now" }),
      form([name, email, { type: "text", name: "appt", label: "Appointment for" }]),
      form([name, email, { type: "select", name: "subject", label: "Subject", options: ["General question", "Book an appointment"] }, message]),
    ]) expect(e).toMatchObject({ requestForms: [{ why: "names an appointment or booking" }], contactForms: [] });
    // or it asks for a date, a time or a service
    expect(form([name, { type: "tel", name: "phone", label: "Phone" }, { type: "date", name: "date", label: "Preferred date" }]).requestForms).toMatchObject([{ why: "asks for a date or a time" }]);
    expect(form([name, email, { type: "text", name: "best_time", label: "Best time" }]).requestForms).toMatchObject([{ why: "asks for a date or a time" }]);
    expect(form([name, email, { type: "select", name: "service", label: "Service", options: ["Cleaning", "Whitening"] }]).requestForms).toMatchObject([{ why: "asks which service" }]);
  });

  it("calls a page a bot check only when it is nothing but the check", () => {
    const check = page([], { title: "Just a moment...", text: "Verify you are human by completing the action below.", status: 403, forms: [] });
    expect(viewOf(check, ctx).evidence.botCheck).toBe(true);
    // a CAPTCHA beside a visible form guards the last step, which the agent never takes
    const guarded = page([], { title: "Request an appointment", h1: "Request an appointment", text: "Name Phone I'm not a robot", embeds: "https://www.google.com/recaptcha/api2/bframe?k=x",
      forms: [{ index: 0, frame: 0, method: "post", action: null, fields: [{ type: "text", name: "name", label: "Name" }, { type: "tel", name: "phone", label: "Phone" }], submitLabel: "Send request", text: "", hint: "" }] });
    expect(viewOf(guarded, ctx).evidence).toMatchObject({ botCheck: false, requestForms: [{}] });
    // the files of a CAPTCHA on an ordinary page mean nothing
    expect(viewOf(page([], { text: "Welcome to our office.", embeds: "https://challenges.cloudflare.com/turnstile/v0/api.js", forms: [] }), ctx).evidence.botCheck).toBe(false);
  });

  it("counts a login only on the booking path", () => {
    const login = page([], { title: "Patient portal", h1: "Sign in", text: "Sign in to see your appointments.", forms: [{ index: 0, frame: 0, method: "post", action: null, fields: [{ type: "email", name: "e", label: "Email" }, { type: "password", name: "p", label: "Password" }], submitLabel: "Sign in", text: "", hint: "" }] });
    expect(viewOf(login, ctx).evidence.loginWall).toBe(false); // a login box on a page nobody was sent to for booking
    expect(viewOf(login, { ...ctx, bookingContext: true }).evidence.loginWall).toBe(true);
  });

  it("reads the outcome from what was on the pages, the most favourable first", () => {
    const none: Evidence = { slots: [], calendar: false, requestForms: [], contactForms: [], phones: [], emails: [], callToBook: null, loginWall: false, loginToBook: [], botCheck: false, accountControls: [], patientFiles: [], chat: false, bookingControls: 0, refusedBooking: [] };
    const seen = (...e: Partial<Evidence>[]) => e.map((x, i) => ({ stepN: i + 1, evidence: { ...none, ...x } }));
    const request = { fields: ["Name"], submit: "Send", why: "names an appointment or booking" as const };
    const contact = { fields: ["Name", "Message"], submit: "Send" };
    expect(outcomeFrom(seen({})).outcome).toBe("no_way");
    expect(outcomeFrom(seen({ phones: ["705-555-0199"] })).outcome).toBe("phone_or_contact");
    expect(outcomeFrom(seen({ contactForms: [contact] })).outcome).toBe("phone_or_contact"); // a general contact form alone
    expect(outcomeFrom(seen({ emails: ["hello@clinic.example"] })).outcome).toBe("phone_or_contact");
    expect(outcomeFrom(seen({ phones: ["705-555-0199"] }, { loginWall: true }))).toMatchObject({ outcome: "needs_login", stepN: 2 });
    expect(outcomeFrom(seen({ loginToBook: ["Log in to book"] })).outcome).toBe("needs_login");
    expect(outcomeFrom(seen({ loginWall: true }, { requestForms: [request] }))).toMatchObject({ outcome: "request_form", stepN: 2 });
    expect(outcomeFrom(seen({ requestForms: [request] }, { loginWall: true }, { calendar: true }))).toMatchObject({ outcome: "booking_step", stepN: 3 });
  });
});

// ---------------------------------------------------------------------------

describe("a run", () => {
  it("reaches the booking step, stops there, and sends nothing", async () => {
    const site = await start(sites.calendarSite());
    const { r, asked } = await run(site, ["Book online"]);
    expect(r).toMatchObject({ status: "done", outcome: "booking_step", reasonKind: null, capped: null, providerDomain: null });
    expect(captions(r)).toEqual(["program: Opened the clinic's website.", 'agent: Followed the link "Book online".']);
    expect(site.sent()).toEqual([]); // no slot held, no form sent, no chat started, no cookie consent given
    expect(site.pages()).toEqual(["/", "/book"]);
    // robots.txt was read before the first page, and the crawler says who it is
    expect(site.hits[0].path).toBe("/robots.txt");
    expect(site.hits.every((h) => h.userAgent.includes("InTheAnswerBot/1.0 (+https://intheanswer.ca/bot)"))).toBe(true);
    expect(AGENT_USER_AGENT).toContain("InTheAnswerBot");
    // on the home page the model was offered navigation, the booking link and the portal, and nothing that acts
    expect(asked).toHaveLength(1); // on the booking page the program ended the run itself: the model was never asked to pick a time
    expect(asked[0].controls.join("\n")).toMatch(/^\[1\] link "Book online" -> \/book$/m);
    expect(asked[0].controls.join("\n")).not.toMatch(/Chat|PDF|Facebook|cookies|705|Email us/i);
    expect(asked[0].task).toBe(TASK.text);

    // what the run leaves behind
    const [row] = await db()`select status, outcome, reason_kind, mode, pages, domain, task_id, task_text, cost_usd::float as cost, must_check, finished_at from patient_test_runs where id=${r.runId}`;
    expect(row).toMatchObject({ status: "done", outcome: "booking_step", reason_kind: null, mode: "test", pages: 2, domain: site.key, task_id: TASK.id, task_text: TASK.text, cost: 0.01 });
    expect(row.finished_at).not.toBeNull();
    expect(row.must_check).toContainEqual({ label: "Book online", why: "booking", state: "opened", by: "agent" });
    const steps = await db()`select n, url, caption, action, pressed, chosen_by, screenshot, text, offered, evidence, decision from patient_test_steps where run_id=${r.runId} order by n`;
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({ n: 1, action: "open", chosen_by: "program", screenshot: `memory:patient-test/${r.runId}/step-01.jpg`, decision: { action: "press", reason: "scripted" } });
    expect(steps[0].text).toContain("We are accepting new patients.");
    expect(steps[1]).toMatchObject({ n: 2, action: "follow", chosen_by: "agent", pressed: "Book online", url: `${site.origin}/book` });
    expect(steps[1].evidence).toMatchObject({ calendar: true, slots: ["9:00 AM", "9:30 AM", "10:00 AM"] });
    expect(files.has(`patient-test/${r.runId}/step-02.jpg`)).toBe(true);
    expect(await db()`select operation, provider, cost_usd::float as usd from cost_records`).toEqual([{ operation: "patient_test_step", provider: "anthropic", usd: 0.01 }]);
    // a patient form offered only as a file is noted, in the program's words, with the link's own words as evidence
    expect(r.blockers).toEqual([{ kind: "download_form", text: BLOCKER_TEXT.download_form, stepN: 1, evidence: 'Link: "New patient form (PDF)"' }]);
  });

  it("opens a booking link itself when the agent stops without having looked", async () => {
    const site = await start(sites.calendarSite());
    const { r, asked } = await run(site, []); // the model stops on the home page at once
    expect(asked).toHaveLength(1);
    expect(r).toMatchObject({ status: "done", outcome: "booking_step" });
    expect(captions(r)).toEqual(["program: Opened the clinic's website.", 'program: Checked the link "Book online".']);
    expect((await db()`select chosen_by from patient_test_steps order by n`).map((s) => s.chosen_by)).toEqual(["program", "program"]);
    expect(r.mustCheck).toContainEqual({ label: "Book online", why: "booking", state: "opened", by: "program" });
    expect(site.sent()).toEqual([]);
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
    expect(asked[1].seen).toContain("A form to ask for an appointment is on the page (it names an appointment or booking");
  });

  it("a CAPTCHA that only guards the form's last step is not a bot check: the form is the outcome", async () => {
    const site = await start(sites.captchaOnFormSite());
    const { r } = await run(site, ["Request an appointment"]);
    expect(r).toMatchObject({ status: "done", outcome: "request_form", reasonKind: null });
    expect(r.blockers.map((b) => b.kind)).toEqual(["form_only"]);
    expect(site.sent()).toEqual([]);
  });

  it("says 'phone or contact form only' for a phone number, and for a general contact form", async () => {
    const phone = await start(sites.phoneSite());
    const a = await run(phone, ["Services", "About"]);
    expect(a.r).toMatchObject({ status: "done", outcome: "phone_or_contact" });
    expect(a.r.blockers).toContainEqual({ kind: "phone_or_contact", text: BLOCKER_TEXT.phone_or_contact, stepN: 1, evidence: "To book an appointment, call us at 705-555-0199" });
    expect(phone.sent()).toEqual([]);

    // a general contact form is not a request form; the agent stopped on the home page, so the program checked the contact page
    const contact = await start(sites.contactFormSite());
    const b = await run(contact, []);
    expect(b.r).toMatchObject({ status: "done", outcome: "phone_or_contact" });
    expect(captions(b.r)).toEqual(["program: Opened the clinic's website.", 'program: Checked the link "Contact".']);
    expect(b.r.blockers).toContainEqual({ kind: "phone_or_contact", text: BLOCKER_TEXT.phone_or_contact, stepN: 2, evidence: "A general contact form (Name, Email, Message)" });
    expect(b.r.mustCheck).toEqual([{ label: "Contact", why: "contact", state: "opened", by: "program" }]);
    expect(contact.sent()).toEqual([]);
  });

  it("says 'found no way to book within N pages' only when every must-check page was opened", async () => {
    const site = await start(sites.nothingWithContactSite());
    const { r, asked } = await run(site, []); // the model stops at once: the program does the checking
    expect(r).toMatchObject({ status: "done", outcome: "no_way", capped: null });
    expect(captions(r)).toEqual(["program: Opened the clinic's website.", 'program: Checked the link "New patients".', 'program: Checked the link "Contact".']);
    expect(r.reason).toMatch(/^Found no way to book within 3 pages: /);
    expect(outcomeText(r.outcome!, r.pages)).toBe("Found no way to book within 3 pages");
    expect(r.mustCheck).toEqual([{ label: "New patients", why: "booking", state: "opened", by: "program" }, { label: "Contact", why: "contact", state: "opened", by: "program" }]);
    expect(asked).toHaveLength(3); // the agent was asked again on each page the program opened
    // with nothing to check and nothing found, the same outcome
    const bare = await start(sites.nothingSite());
    const b = await run(bare, ["Services", "About"]);
    expect(b.r).toMatchObject({ status: "done", outcome: "no_way" });
    expect(b.r.reason).toMatch(/^Found no way to book within 3 pages/);
    expect(b.r.blockers).toContainEqual(expect.objectContaining({ kind: "no_booking_control", text: BLOCKER_TEXT.no_booking_control }));
  });

  it("is inconclusive, 'ran out of time', when a limit comes before the must-check pages are covered", async () => {
    const site = await start(sites.manyBookingLinksSite());
    const { r } = await run(site, [], { limits: { minGapMs: 0, maxPages: 3 } });
    expect(r).toMatchObject({ status: "inconclusive", outcome: null, reasonKind: "ran_out_of_time", capped: "pages" });
    expect(r.steps).toHaveLength(3);
    expect(r.mustCheck.filter((m) => m.state === "pending")).toHaveLength(4);
    expect(r.reason).toMatch(/^ran out of time: 4 page\(s\) every run must check were not reached before the page limit/);
    const [row] = await db()`select status, outcome, reason_kind, started_at from patient_test_runs`;
    expect(row).toMatchObject({ status: "inconclusive", outcome: null, reason_kind: "ran_out_of_time" });
    expect(couldNotCompleteLine({ status: row.status, reasonKind: row.reason_kind, startedAt: row.started_at })).toMatch(/^We could not complete the booking test on \d+ \w+ \d{4}: ran out of time\.$/);
    // with room for all of them, the same site is conclusive
    const again = await start(sites.manyBookingLinksSite());
    const b = await run(again, []);
    expect(b.r).toMatchObject({ status: "done", outcome: "no_way", pages: 7 });
    expect(b.r.reason).toMatch(/^Found no way to book within 7 pages/);
  });

  it("a request form that was seen stands, even when a limit ends the checking", async () => {
    const site = await start(sites.formSite());
    const { r } = await run(site, ["Request an appointment"], { limits: { minGapMs: 0, maxPages: 2 } });
    expect(r).toMatchObject({ status: "done", outcome: "request_form", capped: "pages" });
  });

  it("obeys robots.txt: for the whole site nothing is opened, for one page that page is not", async () => {
    const all = await start(sites.robotsAllSite());
    const a = await run(all, ["Book online"]);
    expect(a.r).toMatchObject({ status: "not_allowed", outcome: null, reasonKind: null, steps: [] });
    expect(all.pages()).toEqual([]); // only robots.txt was read
    expect(a.asked).toHaveLength(0);
    expect((await db()`select status, reason_kind from patient_test_runs`)[0]).toEqual({ status: "not_allowed", reason_kind: null });

    const one = await start(sites.robotsBookSite());
    const b = await run(one, ["Book online"]);
    expect(one.pages()).toEqual(["/"]); // /book was never requested
    expect(b.r.blockers).toContainEqual(expect.objectContaining({ kind: "robots_disallowed", stepN: 1, evidence: expect.stringContaining("disallows InTheAnswerBot at /book") }));
    // a booking control was there and our own rule kept us out: we do not say "phone or contact form only"
    expect(b.r).toMatchObject({ status: "inconclusive", outcome: null, reasonKind: "blocked_link" });
    expect(b.r.mustCheck).toContainEqual({ label: "Book online", why: "booking", state: "refused", by: "agent" });
    expect(b.asked[1].note).toMatch(/"Book online" could not be opened/);
    expect(b.asked[1].controls.join("\n")).not.toContain("Book online"); // and it is not offered again
  });

  it("a login on the booking path is the outcome 'Booking needs a login', with the login page as evidence", async () => {
    const login = await start(sites.loginSite());
    const a = await run(login, ["Book online", "Log in"]);
    expect(a.r).toMatchObject({ status: "done", outcome: "needs_login", reasonKind: null });
    expect(a.r.blockers).toEqual([{ kind: "login_required", text: BLOCKER_TEXT.login_required, stepN: 2, evidence: '"Book online" led to the page "Log in to book" at /booking, which asks for a login' }]);
    expect(login.sent()).toEqual([]);
    expect(a.asked[1].controls.join("\n")).not.toMatch(/Log in/); // the login is never on the list
    expect((await db()`select status, outcome from patient_test_runs`)[0]).toEqual({ status: "done", outcome: "needs_login" });
  });

  it("opens the patients' portal to look, never to sign in: a login there is 'Booking needs a login'", async () => {
    const site = await start(sites.portalLoginSite());
    const { r, asked } = await run(site, ["patient portal", "Sign in", "Create an account"]);
    expect(asked[0].controls.join("\n")).toMatch(/link "patient portal" -> \/portal \(the patients' portal: you may look, you cannot sign in\)/);
    expect(asked[0].controls.join("\n")).not.toMatch(/Staff login|"Log in"/); // a staff door and a bare login are left alone
    expect(asked[1].controls.join("\n")).not.toMatch(/Sign in|Create an account/);
    expect(r).toMatchObject({ status: "done", outcome: "needs_login" });
    expect(r.blockers).toContainEqual({ kind: "login_required", text: BLOCKER_TEXT.login_required, stepN: 2, evidence: '"patient portal" led to the page "Patient portal" at /portal, which asks for a login' });
    expect(site.pages()).toEqual(["/", "/portal"]); // /staff, /login and /portal/register were never requested
    expect(site.sent()).toEqual([]);
    // the program opens the portal itself when the agent does not
    const again = await start(sites.portalLoginSite());
    const b = await run(again, []);
    expect(b.r).toMatchObject({ status: "done", outcome: "needs_login" });
    expect(b.r.mustCheck).toContainEqual({ label: "patient portal", why: "portal", state: "opened", by: "program" });
  });

  it("carries on when the portal shows booking without a login", async () => {
    const site = await start(sites.portalOpenSite());
    const { r, asked } = await run(site, ["Patient portal", "See open times"]);
    expect(r).toMatchObject({ status: "done", outcome: "booking_step" });
    expect(captions(r)).toEqual(["program: Opened the clinic's website.", 'agent: Followed the link "Patient portal".', 'agent: Followed the link "See open times".']);
    expect(asked[1].controls.join("\n")).not.toContain("Register");
    expect(site.pages()).toEqual(["/", "/portal", "/portal/times"]);
    expect(site.sent()).toEqual([]);
  });

  it("reads 'log in to book' as booking needing a login, without pressing it", async () => {
    const site = await start(sites.loginToBookSite());
    const { r } = await run(site, ["Log in to book"]);
    expect(r).toMatchObject({ status: "done", outcome: "needs_login" });
    expect(r.blockers).toContainEqual({ kind: "login_required", text: BLOCKER_TEXT.login_required, stepN: 1, evidence: 'Control: "Log in to book"' });
    expect(site.pages()).toEqual(["/"]);
  });

  it("stops at once at a bot check and concludes nothing", async () => {
    const check = await start(sites.humanCheckSite());
    const b = await run(check, ["Services"]);
    expect(b.r).toMatchObject({ status: "inconclusive", outcome: null, reasonKind: "bot_check" });
    expect(b.r.reason).toMatch(/^stopped by a bot check: /);
    expect(b.r.blockers).toEqual([expect.objectContaining({ kind: "bot_check", text: BLOCKER_TEXT.bot_check, stepN: 1 })]);
    expect(b.asked).toHaveLength(0);
    expect(check.pages()).toEqual(["/"]); // no second try in the same run
    const [row] = await db()`select status, outcome, reason_kind, started_at from patient_test_runs`;
    expect(row).toMatchObject({ status: "inconclusive", outcome: null, reason_kind: "bot_check" });
    expect(couldNotCompleteLine({ status: row.status, reasonKind: row.reason_kind, startedAt: row.started_at })).toMatch(/: stopped by a bot check\.$/);
  });

  it("is inconclusive when the site does not load or is too slow", async () => {
    const broken = await start(sites.brokenSite());
    const a = await run(broken, []);
    expect(a.r).toMatchObject({ status: "inconclusive", outcome: null, reasonKind: "site_error" });
    const slow = await start(sites.bigSlowSite(600));
    const b = await run(slow, [], { limits: { minGapMs: 0, pageTimeoutMs: 150 } });
    expect(b.r).toMatchObject({ status: "inconclusive", outcome: null, reasonKind: "timeout" });
    expect((await db()`select reason_kind from patient_test_runs order by started_at`).map((x) => x.reason_kind)).toEqual(["site_error", "timeout"]);
  });

  it("cancels a request that would send data, and then concludes nothing", async () => {
    const site = await start(sites.trapSite());
    const { r } = await run(site, ["See available times"]);
    expect(site.sent()).toEqual([]); // the POST never left
    expect(r.cancelled).toEqual([{ stepN: 2, method: "POST", host: site.key, path: "/api/times", type: "fetch", counts: true }]);
    expect(r).toMatchObject({ status: "inconclusive", outcome: null, reasonKind: "sends_data" });
    expect(r.reason).toMatch(/a booking tool may be behind it/);
    expect(r.blockers).toContainEqual(expect.objectContaining({ kind: "sends_data", evidence: `POST to ${site.key}/api/times was cancelled` }));
    const [row] = await db()`select status, outcome, reason_kind, cancelled from patient_test_runs`;
    expect(row).toMatchObject({ status: "inconclusive", outcome: null, reason_kind: "sends_data" });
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
    expect(a.r).toMatchObject({ status: "inconclusive", outcome: null, reasonKind: "blocked_link", providerDomain: null }); // never "no way to book" when our own rule kept us out

    // opt-out
    const optedOut = await start(sites.providerSite());
    await addOptOut("127.0.0.2", "asked by email", "email");
    const c2 = await start(sites.linksOutSite(`${optedOut.origin}/clinic-x`, "https://otherclinic.example/"));
    const b = await run(c2, ["Book online"], {}, [optedOut]);
    expect(optedOut.hits).toEqual([]); // not even its robots.txt
    expect(b.r.blockers).toContainEqual(expect.objectContaining({ kind: "provider_opted_out" }));
    expect(b.r).toMatchObject({ status: "inconclusive", reasonKind: "blocked_link" });

    // another clinic we know
    const sister = await start(sites.providerSite({ host: "127.0.0.3" }));
    await makeClinic({ name: "Sister Dental", domain: "127.0.0.3", website: sister.origin });
    const c3 = await start(sites.linksOutSite(`${sister.origin}/clinic-x`, "https://otherclinic.example/"));
    const c = await run(c3, ["Book online"], {}, [sister]);
    expect(sister.hits).toEqual([]);
    expect(c.r.blockers).toContainEqual(expect.objectContaining({ kind: "leaves_site", evidence: expect.stringContaining("another clinic's site") }));
    expect(c.r).toMatchObject({ status: "inconclusive", reasonKind: "blocked_link" });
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

  it("when the model fails, the program still checks what it must, and concludes nothing worse than what it saw", async () => {
    const failing: PatientBrain = async () => { throw new Error("model unavailable"); };
    // the booking link is found by the program alone: the booking step was seen, so it stands
    const cal = await start(sites.calendarSite());
    const a = await runPatientTest({ website: cal.origin, task: TASK }, deps(failing, [cal]));
    expect(a).toMatchObject({ status: "done", outcome: "booking_step" });
    // nothing found, and the agent never looked for itself: nothing is concluded
    const none = await start(sites.nothingSite());
    const b = await runPatientTest({ website: none.origin, task: TASK }, deps(failing, [none]));
    expect(b).toMatchObject({ status: "inconclusive", outcome: null, reasonKind: "model" });
  });
});

// ---------------------------------------------------------------------------

describe("limits", () => {
  it("stops at the page limit and at the time limit, and neither can be raised", async () => {
    const big = await start(sites.bigSlowSite(20));
    const moves = Array.from({ length: 40 }, (_, i) => (i === 0 ? "Read more" : "Next article"));
    const a = await run(big, [...moves], { limits: { minGapMs: 0, maxPages: 4 } });
    expect(a.r).toMatchObject({ capped: "pages", status: "done", outcome: "no_way" }); // nothing was left on the must-check list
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
    expect(again.reason).toMatch(/one run per clinic every 30 days$/);
    expect(site.hits.length).toBe(before); // refused before anything was requested
    await db()`update patient_test_runs set started_at = now() - interval '29 days'`;
    expect((await go()).status).toBe("refused"); // a conclusive run is never retried early
    await db()`update patient_test_runs set started_at = now() - interval '31 days'`;
    expect((await go()).status).toBe("done");
    expect(await db()`select 1 from patient_test_runs`).toHaveLength(2);
  });

  it("allows one retry, a week after a site error or a timeout, and nothing else sooner", async () => {
    const site = await start(sites.phoneSite());
    const sql = db();
    const clinicId = await makeClinic({ website: site.origin, domain: "127.0.0.1" });
    const go = () => { const s = scripted([]); return runPatientTest({ website: site.origin, task: TASK, clinicId }, deps(s.brain, [site])); };
    const earlier = (days: number, kind: string | null, status = "inconclusive") => sql`
      insert into patient_test_runs (clinic_id, task_id, task_text, website, domain, mode, status, reason_kind, started_at, finished_at)
      values (${clinicId}, ${TASK.id}, ${TASK.text}, ${site.origin}, ${site.key}, 'test', ${status}, ${kind}, now() - make_interval(days => ${days}), now())`;

    await earlier(6, "site_error");
    const tooSoon = await go();
    expect(tooSoon.status).toBe("refused");
    expect(tooSoon.reason).toMatch(/it may be tried again once, 7 days after that run$/);
    await sql`update patient_test_runs set started_at = now() - interval '8 days'`;
    expect((await go()).status).toBe("done"); // the one retry
    expect((await go()).status).toBe("refused"); // and no second one

    // a timeout is retried the same way
    await sql`truncate patient_test_runs cascade`;
    await earlier(8, "timeout");
    expect((await go()).status).toBe("done");

    // every other reason waits the 30 days: a bot check, a link we may not open, time running out, sent data, our own error
    for (const kind of ["bot_check", "blocked_link", "ran_out_of_time", "sends_data", "model"]) {
      await sql`truncate patient_test_runs cascade`;
      await earlier(10, kind);
      expect((await go()).status, kind).toBe("refused");
    }
    await sql`truncate patient_test_runs cascade`;
    await earlier(10, null, "not_allowed");
    expect((await go()).status).toBe("refused");

    // the retry is used once in the window: a second site error does not earn another
    await sql`truncate patient_test_runs cascade`;
    await earlier(20, "site_error");
    await earlier(9, "site_error");
    const second = await go();
    expect(second.status).toBe("refused");
    expect(second.reason).toMatch(/the one retry has been used$/);
    expect(site.sent()).toEqual([]);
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
    expect(out.r).toMatchObject({ status: "inconclusive", reasonKind: "blocked_link" });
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
    expect(p).toMatchObject({ status: 0, robotsAllowed: false, fromCache: false });
    expect(p.error).toMatch(/opted out/);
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

describe("what a run allows afterwards", () => {
  const stored = (clinicId: string, status: string, outcome: string | null, kind: string | null, minutesAgo: number, taskId = TASK.id) => db()`
    insert into patient_test_runs (clinic_id, task_id, task_text, website, domain, mode, status, outcome, reason_kind, pages, started_at, finished_at)
    values (${clinicId}, ${taskId}, 'task', 'https://clinic.example', ${`clinic-${clinicId}.example`}, 'test', ${status}, ${outcome}, ${kind}, 6, now() - make_interval(mins => ${minutesAgo}), now())`;

  it("no patient-test outreach until a clinic's latest run is conclusive", async () => {
    const clinicId = await makeClinic({});
    expect(await patientTestOutreachAllowed(clinicId)).toBe(false); // never run
    expect(await latestRun(clinicId)).toBeNull();
    await stored(clinicId, "inconclusive", null, "bot_check", 300);
    expect(await patientTestOutreachAllowed(clinicId)).toBe(false);
    expect(await latestRun(clinicId)).toMatchObject({ conclusive: false, outcomeText: null, line: expect.stringMatching(/^We could not complete the booking test on .+: stopped by a bot check\.$/) });
    await stored(clinicId, "done", "no_way", null, 200);
    expect(await patientTestOutreachAllowed(clinicId)).toBe(true);
    expect(await latestRun(clinicId)).toMatchObject({ conclusive: true, outcome: "no_way", outcomeText: "Found no way to book within 6 pages", line: null });
    await stored(clinicId, "not_allowed", null, null, 100);
    expect(await patientTestOutreachAllowed(clinicId)).toBe(false); // the latest run decides
    await stored(clinicId, "failed", null, null, 50);
    expect(await patientTestOutreachAllowed(clinicId)).toBe(false);
    await stored(clinicId, "done", "needs_login", null, 10);
    expect(await patientTestOutreachAllowed(clinicId)).toBe(true);
    // a run still going changes nothing
    await db()`insert into patient_test_runs (clinic_id, task_id, task_text, website, domain, mode, status) values (${clinicId}, ${TASK.id}, 't', 'https://clinic.example', 'x.example', 'test', 'running')`;
    expect(await patientTestOutreachAllowed(clinicId)).toBe(true);
    // another clinic's run says nothing about this one
    expect(await patientTestOutreachAllowed(await makeClinic({ name: "Other", domain: "other.example" }))).toBe(false);
  });

  it("counts an episode from conclusive runs only, and says how many clinics could not be tested", async () => {
    const sql = db();
    const [c0] = await sql<{ city_id: number; sector_id: number }[]>`select city_id, sector_id from clinics where id=${await makeClinic({ name: "A", domain: "a.example" })}`;
    const [a] = await sql<{ id: string }[]>`select id from clinics where domain='a.example'`;
    const mk = (name: string, over: Record<string, unknown> = {}) => makeClinic({ name, domain: `${name.toLowerCase()}.example`, ...over });
    const [b, c, d, e, f, g] = [await mk("B"), await mk("C"), await mk("D"), await mk("E"), await mk("F"), await mk("G")];
    await stored(a.id, "done", "booking_step", null, 60);
    await stored(b, "done", "request_form", null, 60);
    await stored(c, "done", "needs_login", null, 60);
    await stored(d, "done", "phone_or_contact", null, 60);
    await stored(e, "done", "no_way", null, 60);
    await stored(f, "inconclusive", null, "bot_check", 60); // could not be tested
    await stored(g, "inconclusive", null, "site_error", 60); // could not be tested at first...
    await stored(g, "done", "no_way", null, 59);             // ...its later run on the same day counts
    // not counted: another task, another city, another day, a run still going
    await stored(await mk("H"), "done", "no_way", null, 60, "dental-new-patient-checkup");
    const [milton] = await sql<{ id: number }[]>`select id from cities where name='Milton'`;
    await stored(await mk("I", { city_id: milton.id }), "done", "no_way", null, 60);
    await stored(await mk("J"), "done", "no_way", null, 60 * 24 * 3);
    await sql`insert into patient_test_runs (clinic_id, task_id, task_text, website, domain, mode, status) values (${await mk("K")}, ${TASK.id}, 't', 'https://k.example', 'k.example', 'test', 'running')`;

    const [{ day }] = await sql<{ day: string }[]>`select to_char((now() - interval '60 minutes') at time zone 'America/Toronto', 'YYYY-MM-DD') as day`;
    const counts = await episodeCounts({ taskId: TASK.id, cityId: c0.city_id, sectorId: c0.sector_id, day });
    expect(counts).toEqual({ tested: 6, booking_step: 1, request_form: 1, needs_login: 1, phone_or_contact: 1, no_way: 2, not_tested: 1 });
    expect(counts.tested).toBe(counts.booking_step + counts.request_form + counts.needs_login + counts.phone_or_contact + counts.no_way);
    expect(notTestedLine(counts)).toBe("1 more clinic could not be tested.");
    expect(notTestedLine({ not_tested: 4 })).toBe("4 more clinics could not be tested.");
    expect(notTestedLine({ not_tested: 0 })).toBe("");
    expect(await episodeCounts({ taskId: TASK.id, cityId: milton.id, sectorId: c0.sector_id, day })).toMatchObject({ tested: 1, no_way: 1, not_tested: 0 });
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
    expect(res).toMatchObject({ status: "refused", runId: null, outcome: null, reasonKind: null });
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
    expect(captions(r)).toEqual(["program: Opened the clinic's website.", 'agent: Followed the link "Book online".']);
    expect(site.sent()).toEqual([]);
    expect(site.hits.filter((h) => h.path !== "/favicon.ico").every((h) => h.userAgent.includes("InTheAnswerBot"))).toBe(true);
    expect(s.asked[0].controls.join("\n")).not.toMatch(/Chat|PDF|Facebook|cookies|705|Email us/i);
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
    expect(r).toMatchObject({ status: "inconclusive", outcome: null, reasonKind: "sends_data" });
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

  it("never opens a page robots.txt keeps our crawler from; looks at the portal and reports its login", async () => {
    const one = await start(sites.robotsBookSite());
    const a = await runPatientTest({ website: one.origin, task: TASK }, real(scripted(["Book online"]).brain, [one]));
    expect(one.pages().filter((p) => p !== "/favicon.ico")).toEqual(["/"]);
    expect(a.blockers).toContainEqual(expect.objectContaining({ kind: "robots_disallowed" }));
    expect(a).toMatchObject({ status: "inconclusive", reasonKind: "blocked_link" });
    const portal = await start(sites.portalLoginSite());
    const b = await runPatientTest({ website: portal.origin, task: TASK }, real(scripted([]).brain, [portal])); // the agent stops: the program opens the portal
    expect(b).toMatchObject({ status: "done", outcome: "needs_login" });
    expect(portal.pages().filter((p) => p !== "/favicon.ico")).toEqual(["/", "/portal"]);
    expect(portal.sent()).toEqual([]);
  }, 120_000);

  it("reads a general contact form and a request form apart, and a bot check as a bot check", async () => {
    const contact = await start(sites.contactFormSite());
    const a = await runPatientTest({ website: contact.origin, task: TASK }, real(scripted([]).brain, [contact]));
    expect(a).toMatchObject({ status: "done", outcome: "phone_or_contact" });
    const form = await start(sites.formSite());
    const b = await runPatientTest({ website: form.origin, task: TASK }, real(scripted(["Request an appointment"]).brain, [form]));
    expect(b).toMatchObject({ status: "done", outcome: "request_form" });
    expect(b.blockers).toContainEqual(expect.objectContaining({ kind: "form_only", evidence: "Form fields: Name, Email, Phone, Preferred date, Message" }));
    const check = await start(sites.humanCheckSite());
    const c = await runPatientTest({ website: check.origin, task: TASK }, real(scripted([]).brain, [check]));
    expect(c).toMatchObject({ status: "inconclusive", reasonKind: "bot_check" });
    expect([...contact.sent(), ...form.sent(), ...check.sent()]).toEqual([]);
  }, 150_000);
});
