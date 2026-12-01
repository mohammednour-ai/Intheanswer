import { db } from "../db";
import { localDate } from "../time";
import { INCONCLUSIVE_REASON, OUTCOME_PHRASE, outcomeText, type Outcome, type ReasonKind } from "./types";
import { incompleteLine } from "./words";

/**
 * What a clinic's latest run means for everything after it: what its private
 * page says, and whether the clinic may be written to about this line at all.
 *
 * Owner's decisions of 30 November 2026:
 *   - a run that is not conclusive gets no clip. The clinic's page shows its
 *     visibility result and one plain line: "We could not complete the booking
 *     test on [date]: [reason]."
 *   - no patient-test outreach to a clinic until a run of it is conclusive.
 */

/** "30 November 2026", in Toronto. */
export function runDate(d: Date): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", day: "numeric", month: "long", year: "numeric" }).formatToParts(d);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${get("day")} ${get("month")} ${get("year")}`;
}

/** The reason, in the few plain words a clinic reads, for a run that reached no outcome. */
export function plainReason(run: { status: string; reasonKind: string | null }): string {
  if (run.status === "inconclusive") return INCONCLUSIVE_REASON[run.reasonKind as ReasonKind] ?? "our agent could not finish";
  if (run.status === "not_allowed") return "the site's robots.txt does not allow our crawler";
  return INCONCLUSIVE_REASON.model; // failed, or still running: an error on our side
}

/**
 * The one line for the clinic's page when the run was not conclusive, in the owner's words.
 * Null for a conclusive run: that one has a clip instead.
 */
export function couldNotCompleteLine(run: { status: string; reasonKind: string | null; startedAt: Date }): string | null {
  if (run.status === "done") return null;
  return incompleteLine(localDate(run.startedAt), plainReason(run)); // the one wording, in words.ts
}

export interface LatestRun {
  id: string;
  status: string;
  outcome: Outcome | null;
  reasonKind: string | null;
  pages: number;
  startedAt: Date;
  /** Done with an outcome: the only kind of run a clip, an outreach message or an episode count may rest on. */
  conclusive: boolean;
  /** The outcome as it is stated ("Found no way to book within 6 pages"), or null. */
  outcomeText: string | null;
  /** The line for the clinic's page when there is no outcome, or null. */
  line: string | null;
}

/** A clinic's latest finished run of the patient test, read for what it allows. Null when it has none. */
export async function latestRun(clinicId: string): Promise<LatestRun | null> {
  const [r] = await db()<{ id: string; status: string; outcome: Outcome | null; reason_kind: string | null; pages: number; started_at: Date }[]>`
    select id, status, outcome, reason_kind, pages, started_at from patient_test_runs
    where clinic_id = ${clinicId} and status <> 'running' order by started_at desc limit 1`;
  if (!r) return null;
  const conclusive = r.status === "done" && r.outcome != null;
  return {
    id: r.id, status: r.status, outcome: r.outcome, reasonKind: r.reason_kind, pages: r.pages, startedAt: r.started_at, conclusive,
    outcomeText: conclusive ? outcomeText(r.outcome!, r.pages) : null,
    line: couldNotCompleteLine({ status: r.status, reasonKind: r.reason_kind, startedAt: r.started_at }),
  };
}

/**
 * May this clinic be written to about the patient test? Only when its latest run is conclusive.
 * A clinic never run, or whose latest run could not be completed, gets no patient-test outreach.
 */
export async function patientTestOutreachAllowed(clinicId: string): Promise<boolean> {
  return (await latestRun(clinicId))?.conclusive ?? false;
}

export { OUTCOME_PHRASE };
