import { db } from "../db";
import { OUTCOMES, type Outcome } from "./types";
import { notTestedLine as notTestedWords } from "./words";

/**
 * The counts a city episode states (owner's decision of 30 November 2026):
 * conclusive runs only, and how many clinics could not be tested.
 *
 * One task, one city, one sector, one day. A clinic counts once, by its latest
 * run of that task on that day. A run with an outcome goes under its outcome;
 * any other finished run (nothing could be concluded, robots.txt kept us out,
 * an error on our side) makes the clinic one that could not be tested.
 */

export interface EpisodeCounts {
  /** Clinics with an outcome: the sum of the five below. */
  tested: number;
  booking_step: number;
  request_form: number;
  needs_login: number;
  phone_or_contact: number;
  no_way: number;
  /** Clinics whose latest run reached no outcome. */
  not_tested: number;
}

export interface EpisodeScope {
  taskId: string;
  cityId: number;
  sectorId: number;
  /** The day of the runs, in Toronto: YYYY-MM-DD. */
  day: string;
}

export async function episodeCounts(scope: EpisodeScope): Promise<EpisodeCounts> {
  const rows = await db()<{ outcome: Outcome | null; status: string }[]>`
    select distinct on (r.clinic_id) r.outcome, r.status
    from patient_test_runs r join clinics c on c.id = r.clinic_id
    where r.task_id = ${scope.taskId} and c.city_id = ${scope.cityId} and c.sector_id = ${scope.sectorId}
      and r.status <> 'running'
      and (r.started_at at time zone 'America/Toronto')::date = ${scope.day}::date
    order by r.clinic_id, r.started_at desc`;
  const counts: EpisodeCounts = { tested: 0, booking_step: 0, request_form: 0, needs_login: 0, phone_or_contact: 0, no_way: 0, not_tested: 0 };
  for (const r of rows) {
    if (r.status === "done" && r.outcome && OUTCOMES.includes(r.outcome)) {
      counts[r.outcome]++;
      counts.tested++;
    } else counts.not_tested++;
  }
  return counts;
}

/** The sentence an episode adds when some clinics could not be tested. Empty when all could. */
export function notTestedLine(c: Pick<EpisodeCounts, "not_tested">): string {
  return notTestedWords(c.not_tested); // the one wording, in words.ts: "3 more clinics could not be tested."
}
