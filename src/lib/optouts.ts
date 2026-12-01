import { db } from "./db";
import { env } from "./env";
import { addOptOut, optOutKey, removeOptOut } from "./adapters/optout";
import { isPrivateHost } from "./adapters/http";
import { stopClinic } from "./calls/rules";
import { enqueue } from "./jobs/queue";
import { queueOwnerMail } from "./sending/outbox";
import { addSuppression } from "./sending/suppression";

/**
 * Crawler opt-outs: what one does, and how one is lifted.
 *
 * There are two ways to keep our crawler off a site, both explained on /bot:
 * a Disallow for our user agent in robots.txt (obeyed by every reader, see
 * adapters/http.ts), and the short form on that page. This file is the form's
 * side, and the owner's.
 *
 * An opt-out is honoured at once, with no verification (`optOutSite`):
 *   1. the site is on crawler_optouts: nothing reads it any more (the page
 *      fetcher, the site test and the AI Patient Test all check);
 *   2. queued jobs for tests of its clinics are cancelled;
 *   3. every clinic whose website is that site, or a subdomain of it, is
 *      closed to all outreach, the way "do not contact" closes one;
 *   4. the domain is suppressed for email;
 *   5. its recordings and clips are deleted, at once in a job that retries and
 *      by a daily sweep after that, so 7 days is a ceiling
 *      (src/lib/patientTest/purge.ts).
 *
 * Lifting one (`reEnableSite`) is the owner's alone, and only on a request
 * from an address at that domain. It lets the crawler read the site again and
 * removes the email suppression the opt-out made. It does not reopen the
 * clinic and it queues nothing.
 */

/** Recordings and clips of an opted-out site are gone within this many days. */
export const PURGE_WITHIN_DAYS = 7;
/** Sites one visitor may opt out through the form in 24 hours. Past it, nothing is applied and the owner is told. */
export const FORM_PER_VISITOR_PER_DAY = 5;

export const OPT_OUT_REASON = "the site opted out of our crawler";
/** suppressions.source, and the `source` given to stopClinic, for what an opt-out closes. */
export const OPT_OUT_SOURCE = "crawler_optout";

/**
 * Addresses shared by many unrelated sites. An opt-out covers a domain and its
 * subdomains, so one typed for "wixsite.com" or "on.ca" would close every
 * clinic there on one visitor's word. Such a request is recorded and the owner
 * decides; a clinic's own address on one of them ("name.wixsite.com") is
 * honoured at once like any other.
 */
const SHARED_ADDRESSES = new Set([
  // second-level public suffixes clinics here can sit under
  "on.ca", "qc.ca", "bc.ca", "ab.ca", "mb.ca", "sk.ca", "ns.ca", "nb.ca", "nl.ca", "pe.ca", "yk.ca", "nt.ca", "nu.ca", "gc.ca",
  "co.uk", "org.uk", "com.au", "co.nz",
  // website builders, booking providers and platforms whose own domain hosts many sites
  "wixsite.com", "wix.com", "squarespace.com", "wordpress.com", "weebly.com", "godaddysites.com", "webflow.io", "square.site",
  "business.site", "myshopify.com", "blogspot.com", "github.io", "netlify.app", "vercel.app", "janeapp.com", "google.com",
  "facebook.com", "instagram.com", "linktr.ee", "linkedin.com", "yelp.ca", "yelp.com",
]);

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[a-z]{2,24}$/;

/** Job kinds that test a clinic's site or write to the clinic. Queued ones are cancelled by an opt-out. */
const CLINIC_JOB_KINDS = [
  "find_contact", "audit_clinic", "site_test", "score_clinic", "build_teaser", "verify_teaser", "refresh_teaser",
  "review_lookup", "review_analysis", "propose_pages", "monthly_retest", "purchase_retest", "retest_upgrade",
  "monthly_report", "patient_test_run", "send_letter",
];

/** The site an address names: its host without "www.", or null when it is not a public website address. */
export function siteFromInput(raw: string): string | null {
  let s = raw.replace(/\p{Cc}/gu, "").trim();
  if (!s || s.length > 500 || /\s/.test(s)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = "https://" + s;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null; // an email address, or a mailto: link, is not a website address
  const host = optOutKey(u.hostname);
  if (host.length > 253 || !/^[a-z0-9.-]+$/.test(host) || !/\.[a-z]{2,24}$/.test(host)) return null; // a name with a top-level domain, not an IP address
  if (isPrivateHost(host)) return null;
  return host;
}

const ownSites = () => new Set(["intheanswer.ca", optOutKey(env().APP_URL)]);

const covers = (domain: string, host: string) => host === domain || host.endsWith("." + domain);

/** The clinics whose website is this site or a subdomain of it. */
async function clinicsOf(domain: string): Promise<{ id: string; name: string; status: string }[]> {
  return db()<{ id: string; name: string; status: string }[]>`
    select id, coalesce(site_name, name) as name, status::text from clinics
    where lower(domain) = ${domain} or lower(domain) like ${"%." + domain}`;
}

export interface Applied {
  clinics: { id: string; name: string }[];
  jobsCancelled: number;
  messagesCancelled: number;
  /** True when this call put the domain on the email suppression list. */
  suppressedDomain: boolean;
}

/**
 * What an opt-out stops, for a site that is already on crawler_optouts: queued
 * tests, the clinics, their unsent mail, email to the domain. Safe to run
 * again: the purge job and the daily sweep do, so a clinic found later under
 * an opted-out address is closed too.
 */
export async function applyOptOut(domainRaw: string): Promise<Applied> {
  const sql = db();
  const domain = optOutKey(domainRaw);
  const clinics = await clinicsOf(domain);
  const ids = clinics.map((c) => c.id);

  // Queued work first, so nothing starts while the rest is being closed.
  let jobsCancelled = 0;
  if (ids.length) {
    jobsCancelled += (await sql`
      update jobs set status='cancelled', finished_at=now(), last_error=${OPT_OUT_REASON}
      where status='queued' and kind = any(${CLINIC_JOB_KINDS}) and payload->>'clinicId' = any(${ids})
      returning id`).length;
  }
  // A booking test queued for the site itself, with no clinic.
  const bySite = await sql<{ id: string; website: string | null }[]>`
    select id, payload->>'website' as website from jobs
    where status='queued' and kind='patient_test_run' and payload->>'website' is not null`;
  const siteJobs = bySite.filter((j) => j.website && covers(domain, optOutKey(j.website))).map((j) => j.id);
  if (siteJobs.length) {
    jobsCancelled += (await sql`update jobs set status='cancelled', finished_at=now(), last_error=${OPT_OUT_REASON} where id = any(${siteJobs}) and status='queued' returning id`).length;
  }

  // Each clinic is closed the way "do not contact" closes one: its addresses suppressed, unsent
  // emails and letters cancelled, queued calls cancelled and their requests withdrawn.
  let messagesCancelled = 0;
  for (const c of clinics) {
    await stopClinic(c.id, OPT_OUT_REASON, OPT_OUT_SOURCE);
    // stopClinic cancels the cold sequence and replies; an opt-out stops everything else we would write too
    messagesCancelled += (await sql`
      update messages set status='cancelled', updated_at=now()
      where clinic_id=${c.id} and status in ('draft', 'pending_review', 'held', 'approved', 'scheduled')
        and type not in ('payment_receipt', 'unsubscribe_confirmation', 'owner_alert', 'owner_digest')
      returning id`).length;
  }
  if (ids.length) {
    // a consent to updates given under one of its results pages no longer stands
    await sql`update email_consents set withdrawn_at=now(), withdrawn_reason=${OPT_OUT_REASON}
              where clinic_id = any(${ids}) and withdrawn_at is null`.catch((e: { code?: string }) => {
      if (e.code !== "42P01") throw e;
    });
  }

  // Email to the domain. Recorded on the opt-out when this is what put it there, so lifting removes only that.
  const [had] = await sql`select 1 from suppressions where kind='domain' and value=${domain}`;
  if (!had) {
    await addSuppression("domain", domain, OPT_OUT_REASON, OPT_OUT_SOURCE);
    await sql`update crawler_optouts set suppressed_domain=true where domain=${domain}`;
  }
  return { clinics: clinics.map((c) => ({ id: c.id, name: c.name })), jobsCancelled, messagesCancelled, suppressedDomain: !had };
}

export type OptOutOutcome = "opted_out" | "already" | "needs_owner" | "invalid" | "own_site";

export interface OptOutResult extends Partial<Applied> {
  outcome: OptOutOutcome;
  domain?: string;
}

export interface OptOutInput {
  /** A website address, or a host. */
  website: string;
  source: "form" | "owner" | "email";
  /** Who asked: the form's optional address. */
  email?: string | null;
  /** The form's visitor. */
  ip?: string | null;
  /** The owner's sign-in, when the owner recorded it. */
  actor?: string | null;
  note?: string | null;
  /** The event row was already written (the form writes it under its own lock). */
  logged?: boolean;
}

async function logEvent(e: { domain: string; event: "opted_out" | "needs_owner" | "over_limit" | "re_enabled"; source?: string | null; email?: string | null; ip?: string | null; actor?: string | null; note?: string | null; at?: Date }) {
  await db()`insert into crawler_optout_events (domain, event, source, email, ip, actor, note, at)
             values (${e.domain}, ${e.event}, ${e.source ?? null}, ${e.email ?? null}, ${e.ip ?? null}, ${e.actor ?? null}, ${e.note ?? null}, ${e.at ?? new Date()})`;
}

const cleanEmail = (raw: string | null | undefined): string | null => {
  const e = (raw ?? "").trim().toLowerCase();
  return e.length <= 254 && EMAIL_RE.test(e) ? e : null;
};

/**
 * Opt a site out, at once and without verification. Everything an opt-out does
 * happens here, in order: the block on reading first, so that it stands even
 * if a later step fails and is finished by the job or the daily sweep.
 */
export async function optOutSite(input: OptOutInput, now = new Date()): Promise<OptOutResult> {
  const sql = db();
  const domain = siteFromInput(input.website);
  if (!domain) return { outcome: "invalid" };
  if (ownSites().has(domain)) return { outcome: "own_site", domain };
  const email = cleanEmail(input.email);
  const ip = (input.ip ?? "").replace(/\p{Cc}/gu, "").trim().slice(0, 64) || null;
  const note = (input.note ?? "").replace(/\s+/g, " ").trim().slice(0, 500) || null;

  if (SHARED_ADDRESSES.has(domain)) {
    if (!input.logged) await logEvent({ domain, event: "needs_owner", source: input.source, email, ip, actor: input.actor, note, at: now });
    await queueOwnerMail("owner_alert", `crawler-optout-shared:${domain}:${now.toISOString().slice(0, 10)}`, `Crawler opt-out asked for a shared address: ${domain}`,
      [`Someone asked on the crawler page to opt out ${domain}.`, ``,
       `That address is shared by many sites, so nothing was applied: an opt-out covers a domain and everything under it.`,
       `If a clinic there wants out, enter its own address (for example name.${domain}) in Portal > Settings > Crawler opt-outs.`,
       email ? `They left this address: ${email}` : `They left no address.`].join("\n"));
    return { outcome: "needs_owner", domain };
  }

  const [existing] = await sql`select 1 from crawler_optouts where domain=${domain}`;
  // 1. Nothing reads the site any more. This is the opt-out itself; the rest follows from it.
  await addOptOut(domain, input.source === "form" ? "asked on the crawler page's form" : input.source === "email" ? "asked by email" : "recorded by the owner", input.source, note);
  await sql`update crawler_optouts set email=coalesce(email, ${email}), ip=coalesce(ip, ${ip}),
            purge_due_at=coalesce(purge_due_at, ${new Date(now.getTime() + PURGE_WITHIN_DAYS * 86400e3)}) where domain=${domain}`;
  if (!input.logged) await logEvent({ domain, event: "opted_out", source: input.source, email, ip, actor: input.actor, note, at: now });

  // 2 to 4. Queued tests, the clinics and their mail, email to the domain.
  const applied = await applyOptOut(domain);

  // 5. Recordings and clips: now, in a job that retries; the daily sweep finishes whatever is left.
  await enqueue("purge_optout", `purge_optout:${domain}:${now.toISOString().slice(0, 10)}`, { domain }, { priority: 30, maxAttempts: 5 });

  if (!existing) {
    await queueOwnerMail("owner_alert", `crawler-optout:${domain}:${now.toISOString().slice(0, 10)}`, `Crawler opt-out: ${domain}`,
      [`${domain} was opted out of our crawler (${input.source === "form" ? "the form on the crawler page" : input.source === "email" ? "by email" : "recorded by you"}).`,
       email ? `Address left: ${email}` : `No address was left.`, ``,
       `Done at once:`,
       `- Nothing reads the site any more: no site check, no booking test, no page fetch.`,
       `- ${applied.clinics.length ? `Closed to all outreach: ${applied.clinics.map((c) => c.name).join(", ")}.` : "No clinic on our list has that address."}`,
       `- Queued tests cancelled: ${applied.jobsCancelled}. Unsent emails cancelled: ${applied.messagesCancelled}.`,
       `- Email to ${domain} is suppressed.`,
       `- Its recordings and clips are being deleted now, and within ${PURGE_WITHIN_DAYS} days at the latest.`, ``,
       `To lift it you need a request from an address at ${domain}: ${env().APP_URL.replace(/\/$/, "")}/portal/settings/optouts`].join("\n"));
  }
  return { outcome: existing ? "already" : "opted_out", domain, ...applied };
}

// ---------------------------------------------------------------------------
// The form on /bot
// ---------------------------------------------------------------------------

export interface OptOutForm {
  website: string;
  email?: string | null;
  ip: string;
  /** The field people leave empty and bots fill in. */
  honeypot?: string | null;
}

export type FormOutcome = OptOutOutcome | "bot" | "over_limit";

/**
 * What the form on the crawler page posts. The page shows the same answer
 * whatever comes back from here. One visitor may opt out a few sites a day;
 * past that nothing is applied, the request is kept and the owner is told.
 */
export async function submitOptOutForm(f: OptOutForm, now = new Date()): Promise<{ outcome: FormOutcome; domain?: string }> {
  if ((f.honeypot ?? "").trim()) return { outcome: "bot" };
  const domain = siteFromInput(f.website);
  if (!domain) return { outcome: "invalid" };
  if (ownSites().has(domain)) return { outcome: "own_site", domain };
  const sql = db();
  const ip = f.ip.replace(/\p{Cc}/gu, "").trim().slice(0, 64) || "unknown";
  const email = cleanEmail(f.email);
  const shared = SHARED_ADDRESSES.has(domain);

  // Counted and recorded under one lock, so requests arriving together cannot all pass the limit.
  const allowed = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('crawler_optout_form'))`;
    const [n] = await tx<{ n: number }[]>`
      select count(*)::int as n from crawler_optout_events where source='form' and ip=${ip} and at > ${new Date(now.getTime() - 86400e3)}`;
    const over = n.n >= FORM_PER_VISITOR_PER_DAY;
    // past the limit the requests are still kept, up to a point, so the owner can see what was asked
    if (!over || n.n < FORM_PER_VISITOR_PER_DAY + 20) {
      await tx`insert into crawler_optout_events (domain, event, source, email, ip, at)
               values (${domain}, ${over ? "over_limit" : shared ? "needs_owner" : "opted_out"}, 'form', ${email}, ${ip}, ${now})`;
    }
    return !over;
  });
  if (!allowed) {
    await queueOwnerMail("owner_alert", `crawler-optout-limit:${ip}:${now.toISOString().slice(0, 10)}`, "Crawler opt-out form: one visitor went past the daily limit",
      [`One visitor used the opt-out form on the crawler page more than ${FORM_PER_VISITOR_PER_DAY} times in a day.`,
       `The first ${FORM_PER_VISITOR_PER_DAY} were applied. The rest were not; they are listed in Portal > Settings > Crawler opt-outs, where you can apply them.`,
       `The first one not applied: ${domain}${email ? ` (address left: ${email})` : ""}.`].join("\n"));
    return { outcome: "over_limit", domain };
  }
  const r = await optOutSite({ website: domain, source: "form", email, ip, logged: true }, now);
  return { outcome: r.outcome, domain };
}

// ---------------------------------------------------------------------------
// Lifting an opt-out: the owner only, on a request from an address at that domain
// ---------------------------------------------------------------------------

export type ReEnableResult = { ok: boolean; message: string };

export async function reEnableSite(input: { domain: string; requestedBy: string; actorEmail: string }, now = new Date()): Promise<ReEnableResult> {
  const sql = db();
  const domain = optOutKey(input.domain);
  const [row] = await sql<{ suppressed_domain: boolean; created_at: Date }[]>`select suppressed_domain, created_at from crawler_optouts where domain=${domain}`;
  if (!row) return { ok: false, message: `There is no opt-out for ${domain}.` };
  const email = cleanEmail(input.requestedBy);
  if (!email) return { ok: false, message: "Enter the address the request came from." };
  const from = email.slice(email.indexOf("@") + 1);
  if (!covers(domain, from)) {
    return { ok: false, message: `Not lifted: the request must come from an address at ${domain}, and ${email} is not one.` };
  }
  await logEvent({ domain, event: "re_enabled", source: "owner", email, actor: input.actorEmail, note: `opted out on ${row.created_at.toISOString().slice(0, 10)}`, at: now });
  // only the email suppression this opt-out made; one that was there before, or came from somewhere else, stays
  if (row.suppressed_domain) await sql`delete from suppressions where kind='domain' and value=${domain} and source=${OPT_OUT_SOURCE}`;
  await removeOptOut(domain);
  return { ok: true, message: `The opt-out for ${domain} is lifted: the crawler may read the site again. No clinic was reopened and nothing was queued.` };
}

// ---------------------------------------------------------------------------
// For the portal
// ---------------------------------------------------------------------------

export interface OptOutRow {
  domain: string;
  source: string;
  reason: string;
  email: string | null;
  note: string | null;
  created_at: Date;
  purge_due_at: Date | null;
  purged_at: Date | null;
  purge_note: string | null;
  clinics: number;
}

export async function listOptOuts(): Promise<OptOutRow[]> {
  return db()<OptOutRow[]>`
    select o.domain, o.source, o.reason, o.email, o.note, o.created_at, o.purge_due_at, o.purged_at, o.purge_note,
           (select count(*)::int from clinics c where lower(c.domain) = o.domain or lower(c.domain) like '%.' || o.domain) as clinics
    from crawler_optouts o order by o.created_at desc`;
}

export interface OptOutEvent {
  id: string;
  domain: string;
  event: "opted_out" | "needs_owner" | "over_limit" | "re_enabled";
  source: string | null;
  email: string | null;
  actor: string | null;
  note: string | null;
  at: Date;
}

/** What happened lately, newest first. The visitor's address is kept in the table but not listed. */
export async function listOptOutEvents(limit = 40): Promise<OptOutEvent[]> {
  return db()<OptOutEvent[]>`
    select id::text, domain, event, source, email, actor, note, at from crawler_optout_events order by at desc, id desc limit ${limit}`;
}
