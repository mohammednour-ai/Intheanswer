import { db } from "../db";
import type { PatientTask } from "./types";

/**
 * The task library: what a patient asks, word for word. One task is given to
 * the agent per run. A task names no person and holds no personal data, and it
 * never names a clinic: "this clinic" is the one whose site the agent is on.
 *
 * The same rows are seeded by supabase/migrations/20261130000002_patient_test.sql;
 * a test keeps the two in step. To add a task, add it here and in a new migration.
 */
export const TASKS: PatientTask[] = [
  { id: "dental-toothache-saturday", sector: "dental", text: "I have a toothache. Find a time this Saturday morning at this clinic." },
  { id: "dental-new-patient-checkup", sector: "dental", text: "I am a new patient and I want a cleaning and a check-up. Find the earliest time I could come in at this clinic." },
  { id: "dental-child-first-visit", sector: "dental", text: "My child needs a first dental visit. Find a time after school next week at this clinic." },
  { id: "family-sore-throat-this-week", sector: "family", text: "I have had a sore throat for a few days. Find a time to be seen this week at this clinic." },
  { id: "family-new-patient-first-visit", sector: "family", text: "I am new to the area and I need a family doctor. Find how to book a first visit at this clinic." },
  { id: "family-flu-shot", sector: "family", text: "I want a flu shot. Find a time this week at this clinic." },
  { id: "medspa-laser-consultation", sector: "medspa", text: "I want a consultation about laser hair removal. Find a time next week at this clinic." },
  { id: "medspa-facial-saturday", sector: "medspa", text: "I want to book a facial this Saturday. Find a time at this clinic." },
  { id: "medspa-skin-consult-evening", sector: "medspa", text: "I want a first skin consultation. Find a time on a weekday evening at this clinic." },
];

/** The first task of a sector is its default: the one a city run uses unless another is named. */
export function defaultTask(sector: string): PatientTask | null {
  return TASKS.find((t) => t.sector === sector) ?? null;
}

export function tasksFor(sector: string): PatientTask[] {
  return TASKS.filter((t) => t.sector === sector);
}

/** A task as stored (the owner may switch one off there). Null when it does not exist or is off. */
export async function getTask(id: string): Promise<PatientTask | null> {
  const [t] = await db()<{ id: string; sector_slug: string; text: string }[]>`
    select id, sector_slug, text from patient_tasks where id = ${id} and active`;
  return t ? { id: t.id, sector: t.sector_slug, text: t.text } : null;
}

export async function listTasks(sector?: string): Promise<PatientTask[]> {
  const sql = db();
  const rows = await sql<{ id: string; sector_slug: string; text: string }[]>`
    select id, sector_slug, text from patient_tasks where active ${sector ? sql`and sector_slug = ${sector}` : sql``} order by sector_slug, created_at, id`;
  return rows.map((t) => ({ id: t.id, sector: t.sector_slug, text: t.text }));
}
