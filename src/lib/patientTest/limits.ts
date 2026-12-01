import { db } from "../db";
import { isOptedOut } from "../adapters/optout";
import { getSettings, type AppSettings } from "../settings";
import { localDate, torontoToUtc } from "../time";
import { siteKey } from "./classify";
import { TEST_MODE_HOSTS } from "./policy";
import { RETRY_AFTER_DAYS, RETRY_KINDS, type Limits, type ReasonKind } from "./types";

/**
 * The rules that decide whether a run may start at all. They are checked
 * inside the runner itself, before anything is requested from anyone, so no
 * caller (a job, a script, a test) can start a run around them.
 */

/** Cost records of this line: every model call of a run is recorded under an operation that starts with this. */
export const COST_OPERATION = "patient_test_step";

/** What the agent has spent this calendar month (Toronto), in USD. */
export async function spentThisMonth(now = new Date()): Promise<number> {
  const monthStart = torontoToUtc(`${localDate(now).slice(0, 7)}-01`, "00:00");
  const [r] = await db()<{ usd: number | null }[]>`
    select sum(cost_usd)::float as usd from cost_records where operation like 'patient_test%' and at >= ${monthStart}`;
  return r.usd ?? 0;
}

export type Preflight = { ok: true; settings: AppSettings } | { ok: false; reason: string };

export async function preflight(input: { website: string; clinicId: string | null; testHosts: string[]; limits: Limits; now?: Date }): Promise<Preflight> {
  const sql = db();
  const now = input.now ?? new Date();
  const s = await getSettings();
  if (s.kill_switch) return { ok: false, reason: "the kill switch is on" };
  if (!s.patient_test_enabled) return { ok: false, reason: "the AI Patient Test is switched off" };
  if ((s.patient_test_mode ?? "test") !== "test") return { ok: false, reason: `mode "${s.patient_test_mode}" is not built: only test mode runs` };

  const key = siteKey(input.website);
  if (!key) return { ok: false, reason: "that is not a web address" };
  // Test mode: the test sites a test started, and our own site. Nothing else, whoever asks.
  const isTestSite = input.testHosts.includes(key);
  if (!isTestSite && !(TEST_MODE_HOSTS.includes(key) && !/:\d+$/.test(key))) {
    return { ok: false, reason: `test mode: only test sites and ${TEST_MODE_HOSTS.join(", ")} are opened, not ${key}` };
  }
  const host = key.replace(/:\d+$/, "");

  if (input.clinicId) {
    const [c] = await sql<{ status: string }[]>`select status::text from clinics where id = ${input.clinicId}`;
    if (!c) return { ok: false, reason: "clinic not found" };
    if (["do_not_contact", "suppressed", "closed", "excluded"].includes(c.status)) return { ok: false, reason: `clinic is ${c.status.replace(/_/g, " ")}` };
  }
  if (await isOptedOut(host)) return { ok: false, reason: `${host} asked our crawler to stay away` };

  if (input.clinicId) {
    // One run per clinic per 30 days. Any run that reached the site counts, whatever came of it.
    // One exception (owner, 30 November 2026): a run that could not be completed because the site did not
    // load or took too long may be tried again once, at least 7 days later. Nothing else runs sooner.
    const since = new Date(now.getTime() - input.limits.repeatDays * 86400e3);
    const recent = await sql<{ started_at: Date; status: string; reason_kind: string | null }[]>`
      select started_at, status, reason_kind from patient_test_runs
      where (clinic_id = ${input.clinicId} or (domain = ${key} and clinic_id is not null)) and started_at > ${since}
      order by started_at desc`;
    const last = recent[0];
    if (last) {
      const retryable = last.status === "inconclusive" && RETRY_KINDS.includes(last.reason_kind as ReasonKind);
      const oldEnough = now.getTime() - last.started_at.getTime() >= RETRY_AFTER_DAYS * 86400e3;
      const isTheRetry = retryable && recent.length === 1 && oldEnough; // one retry in the window, not a second
      if (!isTheRetry) {
        const why = retryable && recent.length === 1 ? `: it may be tried again once, ${RETRY_AFTER_DAYS} days after that run`
          : retryable ? ": the one retry has been used" : "";
        return { ok: false, reason: `already run on ${localDate(last.started_at)}: one run per clinic every ${input.limits.repeatDays} days${why}` };
      }
    }
  }

  const cap = Number(s.patient_test_monthly_cap_usd ?? 0);
  const spent = await spentThisMonth(now);
  if (spent >= cap) return { ok: false, reason: `monthly agent spend cap ${cap.toFixed(2)} USD reached (${spent.toFixed(2)} spent)` };
  return { ok: true, settings: s };
}
