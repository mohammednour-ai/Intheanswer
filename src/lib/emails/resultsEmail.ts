import { db } from "../db";
import { ownerDetails } from "../env";
import { BRAND } from "../brand";
import { esc } from "../reports/html";
import { formatLongDate, localDate } from "../time";
import { unsubscribeUrl } from "../tokens";
import { queueMessage, signature } from "../sending/outbox";
import { UPDATES_PER_MONTH, UPDATE_TYPE, standingUpdatesConsent } from "../sending/rules";
import { isSuppressed, normalizeEmail } from "../sending/suppression";

/**
 * "Email me my results": the block under a clinic's results page.
 *
 * A visitor types an address and gets ONE email with the link to the page they
 * are on. Nothing follows it. Under the field is an unticked box: ticked, the
 * address also gets a confirmation and, after that, at most two emails a month
 * (re-test results, service news). The box is never ticked for them.
 *
 * One block for every results page: the report (/r/<token>) and the clip
 * (/c/<code>). It is an HTML string with inline styles and no script, so it
 * can be added to stored report HTML when the page is served and dropped into
 * a React page as it is. `resultsEmailHtml` draws it; `submitResultsEmail`
 * handles what it posts.
 *
 * Every submission is kept in email_consents with the exact text that was
 * shown, the state of the box, the time, the visitor's address and the page.
 * Suppression always wins: an address (or domain) that asked us not to write
 * gets nothing, and no consent stands for it.
 */

export type ResultsPageKind = "report" | "clip";

// ---------------------------------------------------------------------------
// The wording: shown on the page, and stored with every submission
// ---------------------------------------------------------------------------

export const RESULTS_EMAIL_FIELD = "Email";
export const RESULTS_EMAIL_BUTTON = "Email me my results";
export const RESULTS_EMAIL_WHAT = "This sends one email with the link to this page. No follow-up.";

/** The sentence beside the box. The name is the sender's, so the consent names who may write. */
export function updatesSentence(): string {
  return `Yes, ${ownerDetails().businessName} may email me updates about my clinic's results and about its services. I can unsubscribe at any time.`;
}

/** Who is asking, beside the box: name, mailing address, email, website. */
export function resultsSmallPrint(): string {
  const o = ownerDetails();
  return `${o.businessName}, ${o.mailingAddress}, ${o.email}, intheanswer.ca`;
}

/** The exact text of the block, as one string: what is stored as the record of what the visitor saw. */
export function resultsEmailWording(): string {
  return [
    `Field: ${RESULTS_EMAIL_FIELD}`,
    `Button: ${RESULTS_EMAIL_BUTTON}`,
    RESULTS_EMAIL_WHAT,
    `Checkbox (not ticked when the page opens): ${updatesSentence()}`,
    resultsSmallPrint(),
  ].join("\n");
}

/** What the page says after the form was sent. One answer for every valid address, whatever happened to it. */
export const RESULTS_EMAIL_ANSWERS = {
  sent: "Thank you. If we can write to that address, the link to this page will arrive within a few minutes.",
  sent_updates: "Thank you. If we can write to that address, the link to this page will arrive within a few minutes, and a second email will confirm the updates you agreed to.",
  invalid: "That does not look like an email address. Please check it and try again.",
} as const;
export type ResultsEmailState = keyof typeof RESULTS_EMAIL_ANSWERS;

/** The query parameter the page is reopened with after a submission, and the anchor of the block. */
export const RESULTS_EMAIL_PARAM = "mail";
export const RESULTS_EMAIL_ANCHOR = "ita-mail";

export function resultsEmailState(raw: string | null | undefined): ResultsEmailState | null {
  return raw === "sent" || raw === "sent_updates" || raw === "invalid" ? raw : null;
}

/** Where a page goes after a submission: itself, with the answer, at the block. `pagePath` is "/r/<token>" or "/c/<code>". */
export function resultsEmailReturn(pagePath: string, state: ResultsEmailState): string {
  return `${pagePath}?${RESULTS_EMAIL_PARAM}=${state}#${RESULTS_EMAIL_ANCHOR}`;
}

// ---------------------------------------------------------------------------
// The block
// ---------------------------------------------------------------------------

const HONEYPOT = "ita_check_4m";

/**
 * The block as HTML. `action` is where its form posts (same origin: "/r/<token>/email").
 * `state` is the answer to show after a submission; after a valid one the form is replaced by it.
 * Hidden when printed, like the call block, so it never reaches a PDF.
 */
export function resultsEmailHtml(page: { kind: ResultsPageKind; action: string }, state: ResultsEmailState | null = null): string {
  const field = `font:inherit;color:${BRAND.ink};background:#fff;border:1.5px solid ${BRAND.line};border-radius:8px;min-height:48px;padding:0 12px;box-sizing:border-box`;
  const notice = state
    ? `<p role="${state === "invalid" ? "alert" : "status"}" style="margin:0 0 ${state === "invalid" ? "16px" : "0"};padding:12px 16px;border-radius:8px;border:1.5px solid ${state === "invalid" ? BRAND.amber : BRAND.line};background:${state === "invalid" ? "#fff" : BRAND.ground};color:${BRAND.ink}">${esc(RESULTS_EMAIL_ANSWERS[state])}</p>`
    : "";
  const form = state && state !== "invalid" ? "" : `
  <form method="post" action="${esc(page.action)}" style="margin:0">
    <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end">
      <div style="flex:1 1 260px;display:flex;flex-direction:column;gap:6px">
        <label for="ita-mail-email" style="font-weight:600">${esc(RESULTS_EMAIL_FIELD)}</label>
        <input id="ita-mail-email" name="email" type="email" required maxlength="254" autocomplete="email" inputmode="email" style="${field};width:100%">
      </div>
      <button type="submit" style="font:inherit;font-weight:600;min-height:48px;padding:0 20px;border:0;border-radius:8px;background:${BRAND.blue};color:#fff;cursor:pointer">${esc(RESULTS_EMAIL_BUTTON)}</button>
    </div>
    <p style="margin:8px 0 0;color:${BRAND.muted}">${esc(RESULTS_EMAIL_WHAT)}</p>
    <div style="display:flex;gap:10px;align-items:flex-start;margin-top:16px;padding-top:16px;border-top:1px solid ${BRAND.line}">
      <input id="ita-mail-updates" name="updates" type="checkbox" value="yes" style="flex:none;width:20px;height:20px;margin:2px 0 0">
      <div>
        <label for="ita-mail-updates" style="display:block">${esc(updatesSentence())}</label>
        <small style="display:block;margin-top:6px;color:${BRAND.muted}">${esc(resultsSmallPrint())}</small>
      </div>
    </div>
    <div aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden">
      <label for="${HONEYPOT}">Leave this empty</label>
      <input id="${HONEYPOT}" name="${HONEYPOT}" type="text" tabindex="-1" autocomplete="off">
    </div>
  </form>`;
  return `<aside class="ita-mail" id="${RESULTS_EMAIL_ANCHOR}" data-page="${page.kind}" aria-label="${esc(RESULTS_EMAIL_BUTTON)}" style="max-width:1120px;margin:0 auto;padding:8px clamp(20px,4vw,40px) 32px">
<style>@media print{.ita-mail{display:none}}</style>
<div style="position:relative;border:1.5px solid ${BRAND.line};border-radius:12px;padding:20px;background:#fff;color:${BRAND.ink}">
  ${notice}${form}
</div>
</aside>`;
}

// ---------------------------------------------------------------------------
// A submission
// ---------------------------------------------------------------------------

/** Limits against misuse of the form. Counted over the last 24 hours. */
export const RESULTS_EMAIL_LIMITS = {
  /** Emails sent from one page. */
  perPage: 3,
  /** Emails sent to one address, from any page. */
  perAddress: 2,
  /** Submissions from one visitor (IP address), whatever came of them. */
  perVisitor: 5,
  /** Emails sent from all pages together. */
  overall: 100,
} as const;

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[a-z]{2,24}$/;

export interface ResultsEmailTarget {
  kind: ResultsPageKind;
  clinicId: string;
  clinicName: string;
  /** clinics.status: a clinic that asked for no contact is not written to. */
  clinicStatus?: string | null;
  /** The report the page shows, when it is a report page. */
  reportId: string | null;
  /** The absolute address of the page the block is on. This is the link that is emailed. */
  pageUrl: string;
}

export interface ResultsEmailSubmission {
  email: string;
  /** The state of the box. */
  updates: boolean;
  /** The visitor's address, kept with the record. */
  ip: string;
  /** The field people leave empty and bots fill in. */
  honeypot?: string | null;
}

export type ResultsEmailOutcome = "emailed" | "suppressed" | "limit" | "closed" | "error" | "bot" | "invalid";

export interface ResultsEmailResult {
  /** What the page shows. The same for every valid address, so the form reveals nothing. */
  state: ResultsEmailState;
  /** What actually happened: for the record and for tests, never for the page. */
  outcome: ResultsEmailOutcome;
  consentId?: string;
}

/** The form's fields, from a posted form. */
export function readResultsEmailForm(form: FormData, ip: string): ResultsEmailSubmission {
  return {
    email: String(form.get("email") ?? ""),
    updates: form.get("updates") === "yes",
    ip,
    honeypot: String(form.get(HONEYPOT) ?? ""),
  };
}

/** The one email with the link. Every word is ours, so it is sent as it is. */
export function buildLinkEmail(t: Pick<ResultsEmailTarget, "clinicName" | "pageUrl">, toEmail: string, now = new Date()): { subject: string; bodyText: string } {
  const body = [
    `Hello,`,
    ``,
    `You asked us, on the results page for ${t.clinicName}, to email you the link to that page. Here it is:`,
    t.pageUrl,
    ``,
    `This is the only email that request sends. There is no follow-up.`,
    ``,
    signature(),
    ``,
    `--`,
    `You are receiving this because ${toEmail} was entered on that page on ${formatLongDate(now)}. To stop all emails from us, use this link (no login needed): ${unsubscribeUrl(toEmail)}`,
  ].join("\n");
  return { subject: `The link to your results for ${t.clinicName}`, bodyText: body };
}

/** The confirmation of the ticked box: the sentence agreed to, what will come, and how to stop it. */
export function buildUpdatesConfirmation(t: Pick<ResultsEmailTarget, "clinicName" | "pageUrl">, toEmail: string, now = new Date()): { subject: string; bodyText: string } {
  const o = ownerDetails();
  const body = [
    `Hello,`,
    ``,
    `On ${formatLongDate(now)}, on the results page for ${t.clinicName}, this box was ticked for ${toEmail}:`,
    ``,
    `"${updatesSentence()}"`,
    ``,
    `What that means: we may send you at most ${UPDATES_PER_MONTH === 2 ? "two" : UPDATES_PER_MONTH} emails a month. They are re-test results for your clinic and news about our services. Nothing else.`,
    ``,
    `To stop at any time, use this link (no login needed): ${unsubscribeUrl(toEmail)}`,
    `If you did not tick the box, use the same link and we will not write to this address again.`,
    ``,
    `The page: ${t.pageUrl}`,
    ``,
    signature(),
  ].join("\n");
  return { subject: `You agreed to updates from ${o.businessName}`, bodyText: body };
}

/**
 * Handle what the block posted. Stores the submission, and for a valid address that may be
 * written to, queues the one email with the link (and the confirmation when the box was ticked).
 * Neither email is held for review, and nothing is ever scheduled after them.
 */
export async function submitResultsEmail(t: ResultsEmailTarget, s: ResultsEmailSubmission, now = new Date()): Promise<ResultsEmailResult> {
  const state: ResultsEmailState = s.updates ? "sent_updates" : "sent";
  if ((s.honeypot ?? "").trim()) return { state, outcome: "bot" }; // bots get the same answer and nothing happens
  const email = normalizeEmail(s.email);
  if (email.length > 254 || !EMAIL_RE.test(email)) return { state: "invalid", outcome: "invalid" };

  const sql = db();
  const ip = s.ip.replace(/\p{Cc}/gu, "").trim().slice(0, 64) || "unknown";
  const dayAgo = new Date(now.getTime() - 86400e3);
  const closed = t.clinicStatus === "do_not_contact" || t.clinicStatus === "suppressed";
  const sup = await isSuppressed(email);

  // Counted and recorded in one transaction under one lock, so requests arriving together cannot all pass a limit.
  const row = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('results_email'))`;
    const [n] = await tx<{ visitor: number; page: number; address: number; overall: number }[]>`
      select count(*) filter (where ip = ${ip})::int as visitor,
             count(*) filter (where page_url = ${t.pageUrl} and outcome = 'emailed')::int as page,
             count(*) filter (where email = ${email} and outcome = 'emailed')::int as address,
             count(*) filter (where outcome = 'emailed')::int as overall
      from email_consents where created_at > ${dayAgo}`;
    const L = RESULTS_EMAIL_LIMITS;
    const over =
      n.visitor >= L.perVisitor ? "this visitor's daily limit"
      : n.page >= L.perPage ? "this page's daily limit"
      : n.address >= L.perAddress ? "this address's daily limit"
      : n.overall >= L.overall ? "the overall daily limit"
      : null;
    const outcome: ResultsEmailOutcome = closed ? "closed" : sup.suppressed ? "suppressed" : over ? "limit" : "emailed";
    const note = closed ? `the clinic is ${t.clinicStatus}` : sup.suppressed ? `suppressed (${sup.reason})` : over ? `over ${over}` : null;
    const [k] = await tx<{ id: string }[]>`
      insert into email_consents (email, clinic_id, report_id, page_kind, page_url, wording, updates, ip, outcome, note, created_at)
      values (${email}, ${t.clinicId}, ${t.reportId}, ${t.kind}, ${t.pageUrl}, ${resultsEmailWording()}, ${s.updates}, ${ip}, ${outcome}, ${note}, ${now})
      returning id`;
    return { id: k.id, outcome };
  });
  if (row.outcome !== "emailed") return { state, outcome: row.outcome, consentId: row.id };

  try {
    const link = buildLinkEmail(t, email, now);
    const sent = await queueMessage({
      type: "results_link", toEmail: email, subject: link.subject, bodyText: link.bodyText,
      clinicId: t.clinicId, reportId: t.reportId, idempotencyKey: `results-link:${row.id}`, priority: 10,
    });
    let confirmationId: string | null = null;
    if (s.updates) {
      const c = buildUpdatesConfirmation(t, email, now);
      confirmationId = (await queueMessage({
        type: "updates_confirmation", toEmail: email, subject: c.subject, bodyText: c.bodyText,
        clinicId: t.clinicId, idempotencyKey: `updates-confirmation:${row.id}`, priority: 10,
      })).id;
    }
    await sql`update email_consents set link_message_id=${sent.id}, confirmation_message_id=${confirmationId} where id=${row.id}`;
  } catch (e) {
    // Nothing went out, so nothing was agreed to: the record says so and no consent stands.
    await sql`update email_consents set outcome='error', note=${(e as Error).message.slice(0, 300)} where id=${row.id}`;
    return { state, outcome: "error", consentId: row.id };
  }
  return { state, outcome: "emailed", consentId: row.id };
}

// ---------------------------------------------------------------------------
// Updates to an address that ticked the box
// ---------------------------------------------------------------------------

export type UpdateKind = "retest_results" | "service_news";

export interface ConsentedUpdate {
  toEmail: string;
  kind: UpdateKind;
  subject: string;
  /** The message itself, without a footer: the identification and the unsubscribe line are added here. */
  bodyText: string;
  /** What makes this update one update (a re-test's id, a news item's slug): the same key is queued once per address. */
  key: string;
  clinicId?: string | null;
  reportId?: string | null;
}

/**
 * The only way to queue an update (re-test results, service news) to an address that agreed to
 * updates. It refuses when the address is suppressed, when no consent stands, and when the address
 * already has two updates this calendar month (sent or waiting). The send job checks all three
 * again at the moment of sending. An update has no AUTO switch: it waits for the owner's approval.
 */
export async function queueConsentedUpdate(u: ConsentedUpdate, now = new Date()): Promise<{ queued: boolean; reason?: string; id?: string; status?: string }> {
  const sql = db();
  const email = normalizeEmail(u.toEmail);
  const sup = await isSuppressed(email);
  if (sup.suppressed) return { queued: false, reason: `suppressed (${sup.reason})` };
  const consent = await standingUpdatesConsent(email);
  if (!consent) return { queued: false, reason: "no standing consent to updates for this address" };
  const month = localDate(now).slice(0, 7);
  const idempotencyKey = `update:${u.kind}:${u.key}:${email}`;
  const [n] = await sql<{ n: number }[]>`
    select count(*)::int as n from messages
    where type = 'consented_update' and lower(to_email) = ${email}
      and status not in ('cancelled', 'blocked', 'failed', 'expired', 'skipped')
      and idempotency_key is distinct from ${idempotencyKey}
      and to_char(coalesce(sent_at, created_at) at time zone 'America/Toronto', 'YYYY-MM') = ${month}`;
  if (n.n >= UPDATES_PER_MONTH) return { queued: false, reason: `already ${UPDATES_PER_MONTH} updates to this address this month` };
  const body = [
    u.bodyText.trim(),
    ``,
    signature(),
    ``,
    `--`,
    `You are receiving this because on ${formatLongDate(consent.created_at)} ${email} agreed, on ${consent.page_url}, to updates about your clinic's results and about our services (at most ${UPDATES_PER_MONTH === 2 ? "two" : UPDATES_PER_MONTH} emails a month). To stop all emails from us, use this link (no login needed): ${unsubscribeUrl(email)}`,
  ].join("\n");
  const q = await queueMessage({
    type: UPDATE_TYPE, toEmail: email, subject: u.subject, bodyText: body, clinicId: u.clinicId ?? null, reportId: u.reportId ?? null,
    idempotencyKey, priority: 60,
  });
  return { queued: q.created, id: q.id, status: q.status, reason: q.created ? undefined : "this update is already queued for this address" };
}
