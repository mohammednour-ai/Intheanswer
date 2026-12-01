import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { closeDb, db } from "@/lib/db";
import { resetEnvForTests } from "@/lib/env";
import { setMailProvider, type MailProvider, type OutboundMail } from "@/lib/adapters/mail";
import { GET as reportPage } from "@/app/r/[token]/route";
import { POST as postEmail } from "@/app/r/[token]/email/route";
import {
  RESULTS_EMAIL_ANSWERS, RESULTS_EMAIL_BUTTON, RESULTS_EMAIL_LIMITS, RESULTS_EMAIL_WHAT,
  queueConsentedUpdate, resultsEmailHtml, resultsEmailWording, resultsSmallPrint, submitResultsEmail, updatesSentence,
  type ResultsEmailTarget,
} from "@/lib/emails/resultsEmail";
import { sendMessage, queueDueFollowUps, identificationProblems } from "@/lib/sending/send";
import { standingUpdatesConsent } from "@/lib/sending/rules";
import { addSuppression } from "@/lib/sending/suppression";
import { unsubscribe } from "@/lib/unsubscribe";
import { unsubscribeUrl } from "@/lib/tokens";
import { torontoToUtc } from "@/lib/time";
import { makeClinic, makeMessage, resetData } from "./helpers";

// SYNTHETIC data: an invented clinic and invented visitors.

const SITE = "https://intheanswer.test";
const OWNER = { OWNER_NAME: "Sam Owner", OWNER_BUSINESS_NAME: "In The Answer", OWNER_MAILING_ADDRESS: "1 Main St, Barrie ON L4M 1A1", OWNER_PHONE: "705-555-0100" };
const tue10 = torontoToUtc("2026-11-10", "10:00");
const sat23 = torontoToUtc("2026-11-14", "23:00"); // a Saturday night: far outside the sending window
const TOKEN = "results-token-000001";
const ME = "dana@maplegrove.example";

const sent: OutboundMail[] = [];
const fake: MailProvider = {
  async send(m) { sent.push(m); return { id: `re_${sent.length}` }; },
  async getInbound() { throw new Error("not used"); },
  async domainState() { return null; },
  verifyWebhook() { throw new Error("not used"); },
};

async function goLive() {
  Object.assign(process.env, OWNER, { DRY_RUN: "0" });
  resetEnvForTests();
  await db()`update app_settings set dry_run=false, live_enabled=true, dns_verified=true where id`;
}

/** A clinic with a verified report, and the page its block is on. */
async function page(over: { status?: string; token?: string; domain?: string } = {}): Promise<ResultsEmailTarget & { token: string }> {
  const sql = db();
  const token = over.token ?? TOKEN;
  const clinicId = await makeClinic({ name: "Maple Grove Dental", domain: over.domain ?? "maplegrove.example", website: `https://${over.domain ?? "maplegrove.example"}/`, status: over.status ?? "contacted" });
  const [r] = await sql<{ id: string }[]>`
    insert into reports (clinic_id, kind, token, data, html)
    values (${clinicId}, 'teaser', ${token}, ${sql.json({ verified: true, clinic: { name: "Maple Grove Dental" } } as never)},
            '<html><body><main><h1>Report</h1></main><footer class="rp-foot">foot</footer></body></html>')
    returning id`;
  return { kind: "report", clinicId, clinicName: "Maple Grove Dental", clinicStatus: over.status ?? "contacted", reportId: r.id, pageUrl: `${SITE}/r/${token}`, token };
}

const consents = () => db()<{ id: string; email: string; clinic_id: string | null; report_id: string | null; page_kind: string; page_url: string; wording: string; updates: boolean; ip: string | null; outcome: string; note: string | null; created_at: Date; withdrawn_at: Date | null; link_message_id: string | null; confirmation_message_id: string | null }[]>`
  select * from email_consents order by created_at, id`;
const messages = () => db()<{ id: string; type: string; status: string; to_email: string; subject: string; body_text: string; requires_review: boolean; clinic_id: string | null }[]>`
  select id, type::text, status::text, to_email, subject, body_text, requires_review, clinic_id from messages order by created_at, id`;

beforeEach(async () => {
  await resetData();
  sent.length = 0;
  setMailProvider(fake);
  Object.assign(process.env, OWNER, { DRY_RUN: "1" });
  resetEnvForTests();
});
afterAll(async () => {
  setMailProvider(null);
  await closeDb();
});

describe("the block", () => {
  it("shows the field, the button, what it sends, an unticked box with the owner's sentence, and who is asking", () => {
    const html = resultsEmailHtml({ kind: "report", action: "/r/abc/email" });
    expect(updatesSentence()).toBe("Yes, In The Answer may email me updates about my clinic's results and about its services. I can unsubscribe at any time.");
    expect(resultsSmallPrint()).toBe("In The Answer, 1 Main St, Barrie ON L4M 1A1, hello@intheanswer.ca, intheanswer.ca");
    expect(html).toContain('<form method="post" action="/r/abc/email"');
    expect(html).toMatch(/<input id="ita-mail-email" name="email" type="email" required/);
    expect(html).toContain(`>${RESULTS_EMAIL_BUTTON}</button>`);
    expect(RESULTS_EMAIL_BUTTON).toBe("Email me my results");
    expect(html).toContain(RESULTS_EMAIL_WHAT);
    expect(RESULTS_EMAIL_WHAT).toBe("This sends one email with the link to this page. No follow-up.");
    expect(html).toContain("Yes, In The Answer may email me updates about my clinic&#39;s results and about its services. I can unsubscribe at any time.");
    expect(html).toContain("In The Answer, 1 Main St, Barrie ON L4M 1A1, hello@intheanswer.ca, intheanswer.ca");
    // the box is there and is not ticked
    const box = html.match(/<input id="ita-mail-updates"[^>]*>/)![0];
    expect(box).toContain('type="checkbox"');
    expect(box).not.toMatch(/checked/);
    // no script, nothing loaded from anywhere
    expect(html).not.toMatch(/<script|src=|https?:\/\//);
    // what is stored as "the exact text shown" is built from the same strings
    for (const s of ["Email", RESULTS_EMAIL_BUTTON, RESULTS_EMAIL_WHAT, updatesSentence(), resultsSmallPrint()]) expect(resultsEmailWording()).toContain(s);
  });

  it("after a submission shows the answer in place of the form; after a bad address shows both", () => {
    const ok = resultsEmailHtml({ kind: "clip", action: "/c/xyz/email" }, "sent");
    expect(ok).toContain(RESULTS_EMAIL_ANSWERS.sent);
    expect(ok).not.toContain("<form");
    const bad = resultsEmailHtml({ kind: "clip", action: "/c/xyz/email" }, "invalid");
    expect(bad).toContain(RESULTS_EMAIL_ANSWERS.invalid);
    expect(bad).toContain('<form method="post" action="/c/xyz/email"');
  });
});

describe("a submission", () => {
  it("stores the address, the clinic, the exact text shown, the box, the time, the visitor's address and the page", async () => {
    const p = await page();
    const res = await submitResultsEmail(p, { email: "  Dana@MapleGrove.example ", updates: false, ip: "203.0.113.9" }, tue10);
    expect(res).toMatchObject({ state: "sent", outcome: "emailed" });
    const [k] = await consents();
    expect(k).toMatchObject({
      id: res.consentId, email: ME, clinic_id: p.clinicId, report_id: p.reportId, page_kind: "report", page_url: `${SITE}/r/${TOKEN}`,
      wording: resultsEmailWording(), updates: false, ip: "203.0.113.9", outcome: "emailed", withdrawn_at: null,
    });
    expect(k.created_at.getTime()).toBe(tue10.getTime());
    expect(k.wording).toContain("Yes, In The Answer may email me updates about my clinic's results and about its services. I can unsubscribe at any time.");
    expect(k.link_message_id).not.toBeNull();
    expect(k.confirmation_message_id).toBeNull();
  });

  it("queues one email with the link, in fixed wording, approved without review, with identification and unsubscribe", async () => {
    const p = await page();
    await submitResultsEmail(p, { email: ME, updates: false, ip: "203.0.113.9" }, tue10);
    const all = await messages();
    expect(all).toHaveLength(1);
    const m = all[0];
    expect(m).toMatchObject({ type: "results_link", status: "approved", requires_review: false, to_email: ME, clinic_id: p.clinicId, subject: "The link to your results for Maple Grove Dental" });
    expect(m.body_text).toContain(`${SITE}/r/${TOKEN}`);
    expect(m.body_text).toContain("This is the only email that request sends. There is no follow-up.");
    expect(m.body_text).toContain("In The Answer");
    expect(m.body_text).toContain("1 Main St, Barrie ON L4M 1A1");
    expect(m.body_text).toContain(unsubscribeUrl(ME));
    expect(identificationProblems("results_link", m.body_text)).toEqual([]);
    // the gate insists on the unsubscribe link for these emails, as for cold mail
    expect(identificationProblems("results_link", m.body_text.replace(/\/unsubscribe\//g, "/x/"))).toEqual(["the unsubscribe link is missing"]);
    expect(await db()`select kind from jobs`).toEqual([{ kind: "send_message" }]);
    // no consent to updates: the box was not ticked
    expect(await standingUpdatesConsent(ME)).toBeNull();
  });

  it("is sent at once: the cold-email cap, the warm-up and the sending window do not hold it, and it uses up no contact", async () => {
    await goLive();
    await db()`update app_settings set daily_cap_override=0 where id`; // no cold email may leave today
    const p = await page();
    await submitResultsEmail(p, { email: ME, updates: false, ip: "203.0.113.9" }, sat23);
    const [m] = await messages();
    expect(await sendMessage(m.id, undefined, sat23)).toEqual({ outcome: "sent" });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(ME);
    expect(sent[0].headers?.["List-Unsubscribe"]).toContain("/api/unsubscribe/");
    const [c] = await db()`select contact_count, status::text from clinics where id=${p.clinicId}`;
    expect(c).toEqual({ contact_count: 0, status: "contacted" });
  });

  it("with the box ticked also sends the confirmation: the sentence agreed to, two a month at most, how to stop", async () => {
    const p = await page();
    const res = await submitResultsEmail(p, { email: ME, updates: true, ip: "203.0.113.9" }, tue10);
    expect(res).toMatchObject({ state: "sent_updates", outcome: "emailed" });
    const all = await messages();
    expect(all.map((m) => m.type).sort()).toEqual(["results_link", "updates_confirmation"]);
    const c = all.find((m) => m.type === "updates_confirmation")!;
    expect(c).toMatchObject({ status: "approved", requires_review: false, to_email: ME, subject: "You agreed to updates from In The Answer" });
    expect(c.body_text).toContain(`"${updatesSentence()}"`);
    expect(c.body_text).toContain("at most two emails a month");
    expect(c.body_text).toContain("re-test results for your clinic and news about our services");
    expect(c.body_text).toContain(unsubscribeUrl(ME));
    expect(identificationProblems("updates_confirmation", c.body_text)).toEqual([]);
    const [k] = await consents();
    expect(k).toMatchObject({ updates: true, outcome: "emailed", confirmation_message_id: c.id });
    expect(await standingUpdatesConsent(ME)).toMatchObject({ id: k.id, page_url: p.pageUrl });
  });

  it("suppression always wins: a suppressed address or domain gets the same answer, no email, and no consent stands", async () => {
    const p = await page();
    await addSuppression("address", ME, "unsubscribed", "unsubscribe_link");
    await addSuppression("domain", "blocked.example", "asked", "owner");
    const a = await submitResultsEmail(p, { email: ME, updates: true, ip: "203.0.113.9" }, tue10);
    const b = await submitResultsEmail(p, { email: "front@blocked.example", updates: true, ip: "203.0.113.10" }, tue10);
    expect(a).toMatchObject({ state: "sent_updates", outcome: "suppressed" });
    expect(b).toMatchObject({ state: "sent_updates", outcome: "suppressed" });
    expect(await messages()).toHaveLength(0);
    expect(await db()`select 1 from jobs`).toHaveLength(0);
    expect((await consents()).map((k) => [k.outcome, k.updates])).toEqual([["suppressed", true], ["suppressed", true]]); // kept, with why
    expect(await standingUpdatesConsent(ME)).toBeNull();
    expect(await standingUpdatesConsent("front@blocked.example")).toBeNull();
  });

  it("does not write for a clinic that asked for no contact, ignores bots, and asks again for an address that is not one", async () => {
    const closed = await page({ status: "do_not_contact" });
    expect(await submitResultsEmail(closed, { email: ME, updates: false, ip: "203.0.113.9" }, tue10)).toMatchObject({ state: "sent", outcome: "closed" });
    expect(await submitResultsEmail(closed, { email: ME, updates: false, ip: "203.0.113.9", honeypot: "http://spam.example" }, tue10)).toEqual({ state: "sent", outcome: "bot" });
    expect(await submitResultsEmail(closed, { email: "not an address", updates: true, ip: "203.0.113.9" }, tue10)).toEqual({ state: "invalid", outcome: "invalid" });
    expect(await messages()).toHaveLength(0);
    expect((await consents()).map((k) => k.outcome)).toEqual(["closed"]); // the bot and the bad address left nothing
  });

  it("limits what one page, one address and one visitor can send in a day, with the same answer every time", async () => {
    const p = await page();
    const L = RESULTS_EMAIL_LIMITS;
    // one page: three addresses, the fourth is not written to
    const out: string[] = [];
    for (let i = 0; i < L.perPage + 1; i++) {
      const r = await submitResultsEmail(p, { email: `person${i}@maplegrove.example`, updates: false, ip: `198.51.100.${i}` }, tue10);
      expect(r.state).toBe("sent");
      out.push(r.outcome);
    }
    expect(out).toEqual(["emailed", "emailed", "emailed", "limit"]);
    expect(await messages()).toHaveLength(L.perPage);
    // a day later the page may send again
    expect((await submitResultsEmail(p, { email: "later@maplegrove.example", updates: false, ip: "198.51.100.50" }, new Date(tue10.getTime() + 25 * 3600e3))).outcome).toBe("emailed");
  });

  it("limits one address across pages, and one visitor across addresses", async () => {
    const pages = [];
    for (let i = 0; i < 6; i++) pages.push(await page({ token: `results-token-10000${i}`, domain: `clinic${i}.example` }));
    // the same address from three pages: two emails
    const toOne = [];
    for (let i = 0; i < 3; i++) toOne.push((await submitResultsEmail(pages[i], { email: ME, updates: false, ip: `198.51.100.${i}` }, tue10)).outcome);
    expect(toOne).toEqual(["emailed", "emailed", "limit"]);
    // one visitor, a new address each time: five submissions are taken, the sixth is not
    const byOne = [];
    for (let i = 0; i < 6; i++) byOne.push((await submitResultsEmail(pages[i], { email: `v${i}@clinic${i}.example`, updates: false, ip: "203.0.113.77" }, tue10)).outcome);
    expect(byOne).toEqual(["emailed", "emailed", "emailed", "emailed", "emailed", "limit"]);
    const note = (await consents()).filter((k) => k.outcome === "limit").map((k) => k.note).sort();
    expect(note).toEqual(["over this address's daily limit", "over this visitor's daily limit"]);
  });
});

describe("updates to an address that ticked the box", () => {
  const update = (key: string, to = ME) => ({ toEmail: to, kind: "retest_results" as const, subject: "Your re-test results", bodyText: "Hello,\n\nYour clinic was re-tested this week.", key });

  it("are queued only for a standing consent, at most two in a calendar month, and wait for the owner", async () => {
    const p = await page();
    expect(await queueConsentedUpdate(update("r1"), tue10)).toEqual({ queued: false, reason: "no standing consent to updates for this address" });
    await submitResultsEmail(p, { email: ME, updates: true, ip: "203.0.113.9" }, tue10);
    const first = await queueConsentedUpdate(update("r1"), tue10);
    expect(first).toMatchObject({ queued: true, status: "pending_review" }); // no AUTO switch: the owner approves each one
    expect(await queueConsentedUpdate(update("r1"), tue10)).toMatchObject({ queued: false, id: first.id }); // the same update is queued once
    expect((await queueConsentedUpdate({ ...update("news-1"), kind: "service_news" }, tue10)).queued).toBe(true);
    expect(await queueConsentedUpdate(update("r2"), tue10)).toEqual({ queued: false, reason: "already 2 updates to this address this month" });
    // the next calendar month starts a new count
    expect((await queueConsentedUpdate(update("r2"), torontoToUtc("2026-12-01", "10:00"))).queued).toBe(true);
    const [m] = await db()<{ body_text: string }[]>`select body_text from messages where id=${first.id!}`;
    expect(identificationProblems("consented_update", m.body_text)).toEqual([]);
    expect(m.body_text).toContain(unsubscribeUrl(ME));
    expect(m.body_text).toContain(`agreed, on ${p.pageUrl}, to updates`);
  });

  it("the send gate refuses a third update in the same month, and any update without a standing consent, whatever queued it", async () => {
    await goLive();
    const p = await page();
    await submitResultsEmail(p, { email: ME, updates: true, ip: "203.0.113.9" }, tue10);
    const body = ["Hello,", "", "News.", "", "In The Answer", "1 Main St, Barrie ON L4M 1A1", "", `Stop: ${unsubscribeUrl(ME)}`].join("\n");
    // written straight into the table, past the queue function: the gate must still hold
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push(await makeMessage({ type: "consented_update", status: "approved", dry_run: false, to_email: ME, clinic_id: p.clinicId, body_text: body }));
    expect((await sendMessage(ids[0], undefined, sat23)).outcome).toBe("sent"); // not held by the sending window either
    expect((await sendMessage(ids[1], undefined, new Date(sat23.getTime() + 60e3))).outcome).toBe("sent");
    expect(await sendMessage(ids[2], undefined, new Date(sat23.getTime() + 120e3))).toEqual({ outcome: "blocked", reason: "already 2 updates to this address this month" });
    // next month it may go
    const next = await makeMessage({ type: "consented_update", status: "approved", dry_run: false, to_email: ME, clinic_id: p.clinicId, body_text: body });
    expect((await sendMessage(next, undefined, torontoToUtc("2026-12-02", "10:00"))).outcome).toBe("sent");
    // an address that never ticked the box
    const stranger = await makeMessage({ type: "consented_update", status: "approved", dry_run: false, to_email: "other@maplegrove.example", body_text: body.replaceAll(unsubscribeUrl(ME), unsubscribeUrl("other@maplegrove.example")) });
    expect(await sendMessage(stranger, undefined, tue10)).toEqual({ outcome: "blocked", reason: "no standing consent to updates for this address" });
    expect(sent).toHaveLength(3);
  });

  it("unsubscribing withdraws the consent: nothing more is queued or sent", async () => {
    await goLive();
    const p = await page();
    await submitResultsEmail(p, { email: ME, updates: true, ip: "203.0.113.9" }, tue10);
    const waiting = await queueConsentedUpdate(update("r1"), tue10);
    expect(waiting.queued).toBe(true);
    await unsubscribe(ME, "unsubscribe_link");
    const [k] = await consents();
    expect(k.withdrawn_at).not.toBeNull();
    expect(await standingUpdatesConsent(ME)).toBeNull();
    expect((await db()`select status::text from messages where id=${waiting.id!}`)[0].status).toBe("cancelled");
    expect(await queueConsentedUpdate(update("r2"), tue10)).toMatchObject({ queued: false, reason: expect.stringMatching(/^suppressed/) });
    // even one already approved is stopped at the gate
    const body = ["Hello,", "", "In The Answer", "1 Main St, Barrie ON L4M 1A1", "", `Stop: ${unsubscribeUrl(ME)}`].join("\n");
    const late = await makeMessage({ type: "consented_update", status: "approved", dry_run: false, to_email: ME, body_text: body });
    expect((await sendMessage(late, undefined, tue10)).outcome).toBe("blocked");
    expect(sent).toHaveLength(0);
  });
});

describe("on the report page", () => {
  const open = async (token: string, query = "") => {
    const res = await reportPage(new NextRequest(`${SITE}/r/${token}${query}`, { headers: { "user-agent": "Mozilla/5.0 (test reader)" } }), { params: Promise.resolve({ token }) } as never);
    return { status: res.status, html: await res.text() };
  };
  const post = async (token: string, fields: Record<string, string>, ip = "203.0.113.9") => {
    const req = new NextRequest(`${SITE}/r/${token}/email`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": `${ip}, 10.0.0.1` },
      body: new URLSearchParams(fields).toString(),
    });
    return postEmail(req, { params: Promise.resolve({ token }) });
  };

  it("is served under the report, above the footer, and never stored", async () => {
    const p = await page();
    const { status, html } = await open(p.token);
    expect(status).toBe(200);
    expect(html).toContain(`<form method="post" action="/r/${TOKEN}/email"`);
    expect(html).toContain(RESULTS_EMAIL_BUTTON);
    expect(html.indexOf('class="ita-mail"')).toBeGreaterThan(html.indexOf("<main>"));
    expect(html.indexOf('class="ita-mail"')).toBeLessThan(html.indexOf("<footer"));
    const [stored] = await db()<{ html: string }[]>`select html from reports where token=${TOKEN}`;
    expect(stored.html).not.toContain("ita-mail");
  });

  it("sits under the call block when calls are on, and the call block is unchanged", async () => {
    const p = await page();
    Object.assign(process.env, { TWILIO_PHONE_NUMBER: "+17055550199" });
    resetEnvForTests();
    await db()`update app_settings set calls_enabled=true where id`;
    const { html } = await open(p.token);
    delete process.env.TWILIO_PHONE_NUMBER;
    resetEnvForTests();
    expect(html).toContain("Have it call me");
    expect(html.indexOf('class="ita-call"')).toBeLessThan(html.indexOf('class="ita-mail"'));
  });

  it("is not shown for a clinic that asked for no contact", async () => {
    const p = await page({ status: "suppressed" });
    expect((await open(p.token)).html).not.toContain("ita-mail");
  });

  it("takes the form, stores the visitor's address and the page, and sends the visitor back to the answer", async () => {
    const p = await page();
    const res = await post(p.token, { email: ME, updates: "yes" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/r/${TOKEN}?mail=sent_updates#ita-mail`);
    const [k] = await consents();
    expect(k).toMatchObject({ email: ME, updates: true, ip: "203.0.113.9", page_url: `${SITE}/r/${TOKEN}`, page_kind: "report", clinic_id: p.clinicId, report_id: p.reportId, outcome: "emailed" });
    const back = await open(p.token, "?mail=sent_updates");
    expect(back.html).toContain(RESULTS_EMAIL_ANSWERS.sent_updates);
    expect(back.html).not.toContain(`action="/r/${TOKEN}/email"`);
    // box left alone: no consent; a bad address: asked again; an unknown report: nothing
    expect((await post(p.token, { email: "second@maplegrove.example" })).headers.get("location")).toBe(`/r/${TOKEN}?mail=sent#ita-mail`);
    expect((await consents())[1]).toMatchObject({ updates: false });
    expect((await post(p.token, { email: "nope" })).headers.get("location")).toBe(`/r/${TOKEN}?mail=invalid#ita-mail`);
    expect((await post("unknown-token-0000000", { email: ME })).status).toBe(404);
    expect(await consents()).toHaveLength(2);
  });
});

describe("no follow-up", () => {
  it("nothing is ever scheduled after the link: no reminder, no second email, however long we wait", async () => {
    await goLive();
    const p = await page();
    await submitResultsEmail(p, { email: ME, updates: false, ip: "203.0.113.9" }, tue10);
    const [m] = await messages();
    expect((await sendMessage(m.id, undefined, tue10)).outcome).toBe("sent");
    // the cold follow-up scheduler, run every business day for two months, finds nothing to send
    for (let d = 1; d <= 60; d++) expect(await queueDueFollowUps(new Date(tue10.getTime() + d * 86400e3))).toBe(0);
    expect((await messages()).map((x) => x.type)).toEqual(["results_link"]);
    expect(await db()`select kind from jobs where kind <> 'send_message'`).toHaveLength(0);
    expect(sent).toHaveLength(1);
  });
});
