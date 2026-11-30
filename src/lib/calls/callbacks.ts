import { db } from "../db";
import { getSettings } from "../settings";
import { randomToken } from "../tokens";
import type { CallBrief } from "./brief";
import { normalizeCanadianPhone } from "./phone";
import { CONSENT_VALID_DAYS, MAX_ATTEMPTS, logRefusal, requestProblem, suppressPhone } from "./rules";

/**
 * A call back by a person.
 *
 * The rule is the same as for the phone assistant: a clinic's number is
 * phoned only when someone there asked for that call, and the request is
 * stored first (a call_consents row with caller 'person'). There are three
 * ways one comes to exist:
 *   - on a call, the caller asks for a person to call back, or says a clear
 *     yes when the assistant asks (engine.ts);
 *   - on the quote page a report links to, the clinic leaves its number;
 *   - the owner records that a clinic asked some other way (the clinic page).
 *
 * `dialAsPerson` is the dial function for a person: the number is shown only
 * after it has passed the same check the assistant's calls pass. Without a
 * stored request it refuses, and the refusal is kept. Nothing bypasses it.
 */

// ---------------------------------------------------------------------------
// What the assistant may say about a call back
// ---------------------------------------------------------------------------

const CALLS_YOU = /\b(?:will|'ll|can|could|going to|gonna)\s+(?:\w+\s+){0,2}?(?:call|phone|ring)\s+you\b|\b(?:call|phone|ring)\s+you\s+back\b|\bgive\s+you\s+a\s+(?:call|ring)\b/i;
const NEGATED = /\b(?:won't|will not|not|never|no longer|don't|can't|cannot)\b/i;

/**
 * Does this line tell the caller that someone will phone them? A question
 * ("Would you like Sam to call you back?") asks for the request and is fine;
 * so is saying that we will not call.
 */
export function promisesCall(text: string): boolean {
  return text
    .split(/(?<=[.?!])\s+/)
    .some((sentence) => !/\?\s*$/.test(sentence) && CALLS_YOU.test(sentence) && !NEGATED.test(sentence));
}

// ---------------------------------------------------------------------------
// Storing a request
// ---------------------------------------------------------------------------

export interface CallbackRequest {
  clinicId: string | null;
  reportId?: string | null;
  /** As heard or typed. Only a Canadian number with its area code is stored. */
  phone: string;
  contactName?: string | null;
  source: "call" | "quote_form" | "email_reply" | "phone_request" | "in_person";
  /** What the clinic agreed to or asked for, in words: this is the evidence. */
  wording: string;
  note?: string | null;
  /** The call on which it was asked for. */
  callId?: string | null;
  recordedBy: string;
}

/**
 * Store a clinic's request for a person to call it. Returns the request's id,
 * or null when the number is not one we can call (then there is no request and
 * no call). Asking twice does not make two: a request still open for the same
 * number and clinic is returned as it is.
 */
export async function recordCallbackRequest(r: CallbackRequest, now = new Date()): Promise<string | null> {
  const sql = db();
  const phone = normalizeCanadianPhone(r.phone);
  if (!phone) return null;
  const [open] = await sql<{ id: string }[]>`
    select k.id from call_consents k
    where k.caller='person' and k.phone=${phone} and k.clinic_id is not distinct from ${r.clinicId} and k.revoked_at is null
      and k.granted_at > ${new Date(now.getTime() - CONSENT_VALID_DAYS * 86400e3)}
      and not exists (select 1 from calls c where c.consent_id=k.id and c.placed_by='person')
    order by k.granted_at desc limit 1`;
  if (open) return open.id;
  const clean = (v: string | null | undefined, max: number) => (v ?? "").replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) || null;
  const [k] = await sql<{ id: string }[]>`
    insert into call_consents (clinic_id, report_id, phone, source, caller, wording, contact_name, note, call_id, recorded_by, granted_at)
    values (${r.clinicId}, ${r.reportId ?? null}, ${phone}, ${r.source}, 'person', ${r.wording.slice(0, 1000)}, ${clean(r.contactName, 80)},
            ${clean(r.note, 700)}, ${r.callId ?? null}, ${r.recordedBy}, ${now})
    returning id`;
  return k.id;
}

// ---------------------------------------------------------------------------
// The dial function for a person
// ---------------------------------------------------------------------------

export type DialResult = { ok: true; callId: string; phone: string } | { ok: false; reason: string };

/**
 * A person is about to phone a clinic. The call is allowed only on a stored
 * request for that number from that clinic, for a person's call, still
 * standing and not stale: exactly what the assistant's calls need. When it is
 * allowed the call is recorded as started and the number is returned; when it
 * is not, the refusal is kept and nothing is returned to dial.
 *
 * `phone` is only needed when there is no request to read it from (it is then
 * refused, and the refusal names the number).
 */
export async function dialAsPerson(
  input: { consentId: string | null; phone?: string | null; clinicId?: string | null; actorEmail: string },
  now = new Date(),
): Promise<DialResult> {
  const sql = db();
  const [k] = input.consentId
    ? await sql<{ id: string; phone: string; clinic_id: string | null; report_id: string | null; contact_name: string | null }[]>`
        select id, phone, clinic_id, report_id, contact_name from call_consents where id=${input.consentId}`
    : [];
  const typed = input.phone ? normalizeCanadianPhone(input.phone) ?? input.phone.trim().slice(0, 40) : null;
  const phone = typed ?? k?.phone ?? "(no number)";
  const clinicId = k?.clinic_id ?? input.clinicId ?? null;
  const refuse = async (reason: string): Promise<DialResult> => {
    await logRefusal({ placedBy: "person", phone, clinicId, consentId: k?.id ?? null, actor: input.actorEmail, reason });
    return { ok: false, reason };
  };

  const problem = await requestProblem({ phone, clinic_id: clinicId, consent_id: k?.id ?? null }, "person", now);
  if (problem) return refuse(problem);
  if ((await getSettings()).kill_switch) return refuse("the kill switch is on: no outreach of any kind");

  // The fact sheet for the call, frozen with it (loaded here, not at the top: brief.ts reads the payments module, which stores quote requests through this file).
  const { briefForClinic } = await import("./brief");
  const brief = clinicId ? await briefForClinic(clinicId, k!.report_id).catch(() => null) : null;

  // Claimed under the lock the assistant's calls use, so a double click cannot start two.
  const out = await sql.begin(async (tx): Promise<DialResult> => {
    await tx`select pg_advisory_xact_lock(hashtext('place_call'))`;
    const prior = await tx<{ id: string; status: string }[]>`select id, status from calls where consent_id=${k!.id} and placed_by='person' order by created_at`;
    const live = prior.find((c) => c.status === "in_progress");
    if (live) return { ok: true, callId: live.id, phone };
    if (prior.some((c) => c.status === "completed")) return { ok: false, reason: "this call back has already been made" };
    if (prior.length >= MAX_ATTEMPTS) return { ok: false, reason: `already tried ${MAX_ATTEMPTS} times` };
    const [busy] = await tx`select 1 from calls where phone=${phone} and status in ('dialing', 'in_progress') limit 1`;
    if (busy) return { ok: false, reason: "another call to this number is in progress" };
    const [c] = await tx<{ id: string }[]>`
      insert into calls (token, direction, status, placed_by, actor, clinic_id, report_id, consent_id, phone, contact_name, attempts, started_at, brief, dry_run, idempotency_key)
      values (${randomToken(24)}, 'outbound', 'in_progress', 'person', ${input.actorEmail}, ${clinicId}, ${k!.report_id}, ${k!.id}, ${phone}, ${k!.contact_name},
              ${prior.length + 1}, ${now}, ${brief ? tx.json(brief as never) : null}, false, ${`person:${k!.id}:${prior.length + 1}`})
      returning id`;
    return { ok: true, callId: c.id, phone };
  });
  return out.ok ? out : refuse(out.reason);
}

export type PersonOutcome = "spoke" | "no_answer" | "do_not_call";

/** The person records how the call back went. "Asked not to be called" puts the number on the do-not-call list at once. */
export async function finishPersonCall(callId: string, outcome: PersonOutcome, note: string, now = new Date()): Promise<boolean> {
  const sql = db();
  const said = note.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().slice(0, 1000);
  const [c] = await sql<{ id: string; phone: string; clinic_id: string | null }[]>`
    update calls set
      status=${outcome === "no_answer" ? "no_answer" : "completed"},
      outcome=${outcome === "spoke" ? "spoke" : outcome === "do_not_call" ? "not_interested" : null},
      summary=${said || (outcome === "spoke" ? "Call back made." : outcome === "no_answer" ? "Nobody answered the call back." : "Asked not to be called again.")},
      signals = signals || ${sql.json((outcome === "do_not_call" ? { do_not_call: true } : {}) as never)},
      ended_at=${now}, duration_seconds=greatest(0, extract(epoch from (${now}::timestamptz - started_at))::int), updated_at=now()
    where id=${callId} and placed_by='person' and status='in_progress'
    returning id, phone, clinic_id`;
  if (!c) return false;
  if (outcome === "do_not_call") await suppressPhone(c.phone, "asked on a call back not to be called", "call", c.clinic_id);
  return true;
}

// ---------------------------------------------------------------------------
// For the Calls page
// ---------------------------------------------------------------------------

export interface CallbackItem {
  consent_id: string;
  clinic_id: string | null;
  clinic_name: string | null;
  contact_name: string | null;
  source: string;
  wording: string;
  note: string | null;
  granted_at: Date;
  /** Call backs already started on this request. */
  attempts: number;
  /** A call back in progress. Its number and fact sheet are shown; before that, no number is. */
  live: { call_id: string; phone: string; brief: CallBrief | null; started_at: Date } | null;
}

/** Requests for a person's call that are still to be answered, oldest first, and any call back in progress. */
export async function listCallbacks(now = new Date()): Promise<CallbackItem[]> {
  const rows = await db()<(Omit<CallbackItem, "live"> & { live_call_id: string | null; live_phone: string | null; live_brief: CallBrief | null; live_started_at: Date | null })[]>`
    select k.id as consent_id, k.clinic_id, coalesce(cl.site_name, cl.name) as clinic_name, k.contact_name, k.source, k.wording, k.note, k.granted_at,
           (select count(*)::int from calls c where c.consent_id=k.id and c.placed_by='person') as attempts,
           live.id as live_call_id, live.phone as live_phone, live.brief as live_brief, live.started_at as live_started_at
    from call_consents k
    left join clinics cl on cl.id = k.clinic_id
    left join lateral (
      select c.id, c.phone, c.brief, c.started_at from calls c
      where c.consent_id=k.id and c.placed_by='person' and c.status='in_progress' order by c.created_at desc limit 1) live on true
    where k.caller='person' and k.revoked_at is null
      and (live.id is not null or (
        k.granted_at > ${new Date(now.getTime() - CONSENT_VALID_DAYS * 86400e3)}
        and not exists (select 1 from calls c where c.consent_id=k.id and c.placed_by='person' and c.status='completed')
        and (select count(*) from calls c where c.consent_id=k.id and c.placed_by='person') < ${MAX_ATTEMPTS}))
    order by k.granted_at`;
  return rows.map(({ live_call_id, live_phone, live_brief, live_started_at, ...r }) => ({
    ...r,
    live: live_call_id && live_phone && live_started_at ? { call_id: live_call_id, phone: live_phone, brief: live_brief, started_at: live_started_at } : null,
  }));
}

export interface RefusalItem {
  id: string;
  at: Date;
  placed_by: "agent" | "person";
  clinic_id: string | null;
  clinic_name: string | null;
  actor: string | null;
  reason: string;
}

/** The calls the dial check refused, newest first. The number is not listed: it was not to be called. */
export async function listRefusals(limit = 30): Promise<RefusalItem[]> {
  return db()<RefusalItem[]>`
    select r.id::text, r.at, r.placed_by, r.clinic_id, coalesce(cl.site_name, cl.name) as clinic_name, r.actor, r.reason
    from call_refusals r left join clinics cl on cl.id = r.clinic_id
    order by r.at desc limit ${limit}`;
}
