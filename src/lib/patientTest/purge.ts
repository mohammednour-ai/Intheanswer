import { db } from "../db";
import { register } from "../jobs/handlers";
import type { JobContext } from "../jobs/queue";
import { registerScheduled } from "../schedule/tick";
import { queueOwnerMail } from "../sending/outbox";
import { deleteFiles as storeDeleteFiles, deleteFolder as storeDeleteFolder } from "../storage";
import { optOutKey } from "../adapters/optout";
import { PURGE_WITHIN_DAYS, applyOptOut } from "../optouts";

/**
 * Deleting what we hold of a site that opted out of our crawler: the pictures
 * and the screen recording of its AI Patient Test runs, its clips, and the
 * copies of its pages. The owner's rule is "within 7 days"; the code does it
 * at once (job `purge_optout`, queued by the opt-out, retried on failure) and
 * a daily sweep finishes whatever is left, so 7 days is a ceiling.
 *
 * The run rows stay (status and outcome, no pictures) as the record that a
 * run happened. When the deletion has finished, crawler_optouts.purged_at
 * says so.
 */

export interface PurgeDeps {
  deleteFiles?: (refs: string[]) => Promise<number>;
  deleteFolder?: (prefix: string) => Promise<number>;
}

export interface PurgeResult {
  domain: string;
  /** Runs whose pictures and recording were deleted. */
  runs: number;
  /** Stored files deleted. */
  files: number;
  clips: number;
  /** Cached copies of the site's pages deleted. */
  pages: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const covers = (domain: string, host: string) => host === domain || host.endsWith("." + domain);
/** "example.ca:8080" -> "example.ca" (a run's site key may carry a port). */
const hostOnly = (key: string | null) => (key ?? "").replace(/:\d+$/, "");

/**
 * Delete every recording we hold of this site and its subdomains. Files first,
 * then the rows that pointed at them, so a failure part way leaves the rows in
 * place and the next try finds the same work. Safe to run again.
 */
export async function purgeSiteRecordings(domainRaw: string, deps: PurgeDeps = {}): Promise<PurgeResult> {
  const sql = db();
  const delFiles = deps.deleteFiles ?? storeDeleteFiles;
  const delFolder = deps.deleteFolder ?? storeDeleteFolder;
  const domain = optOutKey(domainRaw);
  const like = "%." + domain;

  const clinicIds = (await sql<{ id: string }[]>`select id from clinics where lower(domain) = ${domain} or lower(domain) like ${like}`).map((c) => c.id);
  const runs = await sql<{ id: string; domain: string; provider_domain: string | null; clinic_id: string | null; frames: { file?: string }[] }[]>`
    select id, domain, provider_domain, clinic_id, frames from patient_test_runs
    where split_part(domain, ':', 1) = ${domain} or split_part(domain, ':', 1) like ${like}
       or split_part(coalesce(provider_domain, ''), ':', 1) = ${domain} or split_part(coalesce(provider_domain, ''), ':', 1) like ${like}
       or clinic_id = any(${clinicIds})`;
  // A run on the site itself (or of one of its clinics) loses everything. A run of another clinic that
  // only followed a booking link to this site loses its recording and the pictures taken on this site.
  const own = runs.filter((r) => covers(domain, hostOnly(r.domain)) || (r.clinic_id != null && clinicIds.includes(r.clinic_id)));
  const visiting = runs.filter((r) => !own.includes(r));

  let files = 0;
  for (const r of own) {
    const shots = await sql<{ screenshot: string }[]>`select screenshot from patient_test_steps where run_id=${r.id} and screenshot is not null`;
    const refs = [...shots.map((s) => s.screenshot), ...r.frames.map((f) => f.file ?? "").filter(Boolean)];
    if (refs.length) files += await delFiles(refs);
    // whatever else sits in the run's folder: a frame written after the row was saved, a file no row points to
    if (UUID.test(r.id)) await delFolder(`patient-test/${r.id}`);
    await sql`update patient_test_steps set screenshot=null where run_id=${r.id} and screenshot is not null`;
    await sql`update patient_test_runs set frames='[]'::jsonb where id=${r.id}`;
  }
  for (const r of visiting) {
    const steps = await sql<{ n: number; url: string; screenshot: string | null }[]>`select n, url, screenshot from patient_test_steps where run_id=${r.id}`;
    const here = steps.filter((s) => s.screenshot && covers(domain, optOutKey(s.url)));
    const refs = [...here.map((s) => s.screenshot!), ...r.frames.map((f) => f.file ?? "").filter(Boolean)];
    if (refs.length) files += await delFiles(refs);
    if (here.length) await sql`update patient_test_steps set screenshot=null where run_id=${r.id} and n = any(${here.map((s) => s.n)})`;
    await sql`update patient_test_runs set frames='[]'::jsonb where id=${r.id}`;
  }

  const runIds = runs.map((r) => r.id);
  const clips = (await sql`delete from clips where run_id = any(${runIds}) or clinic_id = any(${clinicIds}) returning id`).length;
  const pages = (await sql`delete from page_cache where lower(domain) = ${domain} or lower(domain) like ${like} returning url`).length;
  return { domain, runs: runs.length, files, clips, pages };
}

/**
 * Purge one opted-out site and record it on the opt-out. A failure is recorded
 * too (and thrown, so a job retries); `purged_at` is set only when everything
 * was deleted.
 */
export async function purgeOptOut(domainRaw: string, deps: PurgeDeps = {}, now = new Date()): Promise<PurgeResult> {
  const sql = db();
  const domain = optOutKey(domainRaw);
  try {
    const r = await purgeSiteRecordings(domain, deps);
    const what = `${r.runs} run(s), ${r.files} file(s), ${r.clips} clip(s), ${r.pages} cached page(s) deleted`;
    // the first finished purge is the date that answers "when was it gone"; a later sweep only adds to the note when it found more
    await sql`update crawler_optouts set
                purged_at = coalesce(purged_at, ${now}),
                purge_note = case when purged_at is null or ${r.runs + r.clips + r.pages} > 0 then ${what} else purge_note end
              where domain=${domain}`;
    return r;
  } catch (e) {
    await sql`update crawler_optouts set purge_note=${("failed: " + (e as Error).message).slice(0, 500)} where domain=${domain} and purged_at is null`;
    throw e;
  }
}

/** The job an opt-out queues: close anything that appeared since, then delete. Retries with backoff. */
async function handlePurge(ctx: Pick<JobContext, "job" | "log">) {
  const { domain } = ctx.job.payload as { domain: string };
  const [standing] = await db()`select 1 from crawler_optouts where domain=${optOutKey(domain)}`;
  if (!standing) return { skipped: "the opt-out was lifted" };
  await applyOptOut(domain);
  const r = await purgeOptOut(domain);
  await ctx.log("opt-out purge finished", r);
  return r;
}
register("purge_optout", handlePurge);

/**
 * Every day, for every standing opt-out: close any clinic that turned up under
 * that address since, and delete anything recorded that is still there (a
 * purge that failed, a run that was in flight when the site opted out). The
 * owner hears of a purge that is past its 7 days.
 */
export async function sweepOptOuts(now = new Date(), deps: PurgeDeps = {}): Promise<{ swept: number; failed: string[]; overdue: string[] }> {
  const rows = await db()<{ domain: string; purge_due_at: Date | null; created_at: Date; purged_at: Date | null }[]>`
    select domain, purge_due_at, created_at, purged_at from crawler_optouts order by created_at`;
  const failed: string[] = [];
  const overdue: string[] = [];
  for (const o of rows) {
    try {
      await applyOptOut(o.domain);
      await purgeOptOut(o.domain, deps, now);
    } catch (e) {
      failed.push(o.domain);
      const due = o.purge_due_at ?? new Date(o.created_at.getTime() + PURGE_WITHIN_DAYS * 86400e3);
      if (!o.purged_at && due.getTime() <= now.getTime()) {
        overdue.push(o.domain);
        await queueOwnerMail("owner_alert", `optout-purge-overdue:${o.domain}:${now.toISOString().slice(0, 10)}`, `Overdue: recordings of ${o.domain} are not deleted yet`,
          [`${o.domain} opted out of our crawler on ${o.created_at.toISOString().slice(0, 10)}. Its recordings and clips were to be gone within ${PURGE_WITHIN_DAYS} days, and the deletion is still failing:`,
           (e as Error).message.slice(0, 300), ``, `The sweep tries again every day. Check the storage settings.`].join("\n"));
      }
    }
  }
  return { swept: rows.length, failed, overdue };
}

registerScheduled({
  name: "optout_sweep",
  every: "day",
  // not a pipeline task: it deletes and closes, so it runs with the kill switch on too
  run: async ({ now }) =>
    sweepOptOuts(now).catch((e: { code?: string }) => {
      // before the opt-out migrations are applied there is nothing to sweep
      if (e.code === "42P01" || e.code === "42703") return { skipped: "the opt-out tables are not there yet: apply the 20261130 migrations" };
      throw e;
    }),
});
