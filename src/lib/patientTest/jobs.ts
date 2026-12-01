import { db } from "../db";
import { register } from "../jobs/handlers";
import { PermanentJobError, enqueue, type JobContext } from "../jobs/queue";
import { siteKey } from "./classify";
import { runPatientTest } from "./runner";
import { defaultTask, getTask } from "./tasks";
import { outcomeText, type RunResult } from "./types";

/**
 * The job that runs one AI Patient Test: `patient_test_run`.
 *
 * Payload: `{ clinicId?, website?, taskId? }`. With a clinic, the agent starts
 * on that clinic's website with the default task of its sector; with only a
 * website (test mode: our own site), a task must be named.
 *
 * The rules that decide whether a run may start are inside the runner, not
 * here, so this job cannot get around them: while the line is off, in test
 * mode for any site that is not a test site, within 30 days of the last run,
 * (but for the one retry a week after a site error or a timeout), or over the
 * monthly spend cap, the run is refused and the job says why.
 * A refusal is a result, not a failure: nothing is retried.
 */

export interface PatientTestPayload {
  clinicId?: string | null;
  website?: string | null;
  taskId?: string | null;
}

/** A few lines about a run, for a job result or a terminal. */
export function summarize(r: RunResult) {
  return {
    runId: r.runId,
    status: r.status,
    outcome: r.outcome ? outcomeText(r.outcome, r.steps.length) : null,
    reasonKind: r.reasonKind,
    reason: r.reason,
    steps: r.steps.length,
    seconds: Math.round(r.durationMs / 1000),
    blockers: r.blockers.map((b) => b.kind),
    costUsd: Number(r.costUsd.toFixed(4)),
  };
}

export async function handlePatientTestRun(ctx: Pick<JobContext, "job" | "log" | "cost">) {
  const p = ctx.job.payload as PatientTestPayload;
  const sql = db();
  let website = p.website ?? null;
  let clinicName: string | null = null;
  let sector: string | null = null;
  if (p.clinicId) {
    const [c] = await sql<{ website: string | null; name: string; sector: string | null }[]>`
      select c.website, coalesce(c.site_name, c.name) as name, s.slug as sector
      from clinics c left join sectors s on s.id = c.sector_id where c.id = ${p.clinicId}`;
    if (!c) throw new PermanentJobError("clinic not found");
    website = website ?? c.website;
    clinicName = c.name;
    sector = c.sector;
  }
  if (!website) throw new PermanentJobError("no website to start on");
  const task = p.taskId ? await getTask(p.taskId) : sector ? defaultTask(sector) : null;
  if (!task) throw new PermanentJobError(p.taskId ? `task "${p.taskId}" does not exist or is switched off` : "no task: name one with taskId");
  const r = await runPatientTest(
    { website, task, clinicId: p.clinicId ?? null, clinicName },
    { cost: ctx.cost, log: (m, d) => ctx.log(m, d) },
  );
  return summarize(r);
}

register("patient_test_run", handlePatientTestRun);

/** Queue one run. For a clinic, at most one job a calendar month (the 30-day rule is checked again when it runs). */
export async function queuePatientTest(p: PatientTestPayload, now = new Date()) {
  const who = p.clinicId ?? `site:${siteKey(p.website ?? "") ?? "unknown"}:${now.getTime()}`;
  const key = p.clinicId ? `patient_test:${who}:${now.toISOString().slice(0, 7)}` : `patient_test:${who}`;
  return enqueue("patient_test_run", key, { ...p }, { maxAttempts: 2, priority: 70 });
}
