import type { EpisodeCounts } from "@/lib/patientTest/journey";

/**
 * The latest public counts of the AI Patient Test ("Can AI book you?"), shown on the home page
 * and on /how-we-tested-booking. Like tested.ts, a count is typed here only after it was counted,
 * with its date and the query that produced it; count again before changing it.
 *
 * null until the first real run (Barrie, dental, when the owner says so). While it is null the
 * home page band and the method page do not appear: nothing about a test that has not run goes live.
 */
export type PatientTested = Omit<EpisodeCounts, "clinicNames" | "sample"> & {
  /** How the counts were produced, for the next person who checks them. */
  query: string;
};

export const PATIENT_TESTED: PatientTested | null = null;

/** What each outcome means, for the method page. */
export const OUTCOME_MEANING = {
  booking_step: "It reached a page where a patient could choose a time. It stopped there, without choosing one.",
  request_form: "It reached a form for asking for an appointment, with no calendar. It did not fill it in.",
  phone_only: "The only way to book it could find was to phone the clinic.",
  no_way: "It found no booking link, no request form and no instruction to phone for an appointment.",
} as const;
