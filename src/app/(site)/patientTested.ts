import type { EpisodeCounts, Outcome } from "@/lib/patientTest/journey";

/**
 * The latest public counts of the AI Patient Test ("Can AI book you?"), shown on the home page
 * and on /how-we-tested-booking. Like tested.ts, a count is typed here only after it was counted,
 * with its date and the query that produced it; count again before changing it.
 *
 * null until the first real run (Barrie, dental, when the owner says so). While it is null the
 * home page band and the method page describe the test without a single figure (owner, 2026-11-30):
 * nothing about a run that has not happened goes live.
 */
export type PatientTested = Omit<EpisodeCounts, "clinicNames" | "sample"> & {
  /** How the counts were produced, for the next person who checks them. */
  query: string;
};

export const PATIENT_TESTED: PatientTested | null = null;

/** The task shown as an example before the first run: the one the Barrie dental run will use. */
export const EXAMPLE_TASK = "I have a toothache. Find a time this Saturday morning at this clinic.";

/** What each of the five outcomes means, for the home page and the method page. */
export const OUTCOME_MEANING: Record<Outcome, string> = {
  booking_step: "It reached a page where a patient could choose a time. It stopped there, without choosing one.",
  request_form: "It reached a form for asking for an appointment, with no calendar. It did not fill it in.",
  needs_login: "Booking sits behind a login. It stopped at the login page: it never logs in or creates an account.",
  phone_or_contact: "The only ways in that it could find were a phone number or a general contact form.",
  no_way: "It found no booking link, no request form, no contact form and no phone number, after the pages every run must check.",
};

