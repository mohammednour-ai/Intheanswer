/**
 * Invented sample runs for building and checking the pictures of the AI
 * Patient Test before a real run exists. The clinics, their websites and every
 * count here are made up; anything drawn from them is labelled "Sample".
 *
 * They are written the way a real run is stored: each step's caption is one of
 * the program's own sentences, each blocker is one of the runner's fixed kinds
 * with its fixed text, and every fact is words that are on the drawn page.
 */
import type { EpisodeCounts, IncompleteRun, PatientJourney, PatientTask } from "./journey";
import { BLOCKER_TEXT, INCONCLUSIVE_REASON, type BlockerKind } from "./types";

export const SAMPLE_TASK: PatientTask = {
  id: "dental-toothache-saturday",
  vertical: "dental",
  text: "I have a toothache. Find a time this Saturday morning at this clinic.",
};

const shot = (n: number) => `/c/sample/shot/${n}`;
const blocker = (kind: BlockerKind, stepN: number, evidence: string) => ({ kind, text: BLOCKER_TEXT[kind], stepN, evidence });

/** An invented clinic whose booking path an agent can follow to the calendar. */
export const SAMPLE_REACHED: PatientJourney = {
  code: "sample",
  clinicName: "Sample Dental Studio",
  clinicDomain: "sample-dental.example",
  city: "Barrie",
  task: SAMPLE_TASK,
  ranOn: "2026-11-29",
  steps: [
    { n: 1, url: "https://sample-dental.example/", caption: "Opened the clinic's website.", screenshot: shot(1), atMs: 0, chosenBy: "program", focus: { x: 0.848, y: 0.018, w: 0.114, h: 0.068 } },
    { n: 2, url: "https://book.sample-provider.example/sample-dental", caption: "Followed \"Book online\" to the booking page on book.sample-provider.example.", screenshot: shot(3), atMs: 9400, chosenBy: "agent", focus: { x: 0.038, y: 0.408, w: 0.418, h: 0.097 } },
    { n: 3, url: "https://book.sample-provider.example/sample-dental", caption: "Pressed \"Emergency visit\".", screenshot: shot(5), atMs: 18700, chosenBy: "agent", focus: { x: 0.672, y: 0.27, w: 0.094, h: 0.272 } },
  ],
  pages: 3,
  outcome: "booking_step",
  outcomeNote: "Times a patient could pick were shown (9:00, 9:30, 10:30). The agent picked nothing.",
  blockers: [blocker("download_form", 1, "Link: \"New patient form (PDF)\"")],
  facts: {
    hours: { value: "Monday to Friday, 8:00 to 6:00", quote: "Monday to Friday, 8:00 to 6:00", stepN: 1 },
    newPatients: { value: "Accepting new patients", quote: "Now accepting new patients.", stepN: 1 },
    emergency: { value: "Emergency visits offered", quote: "Emergency visits offered.", stepN: 1 },
  },
  visibility: { recommended: 0, asked: 6, testedOn: "2026-11-22" },
  providerDomain: "book.sample-provider.example",
  sample: true,
};

/** The same invented clinic one month earlier, before its booking link was added to the menu: the "before" of a re-test. */
export const SAMPLE_REACHED_BEFORE: PatientJourney = {
  ...SAMPLE_REACHED,
  code: "sample-before",
  ranOn: "2026-10-29",
  steps: [
    { n: 1, url: "https://sample-dental.example/", caption: "Opened the clinic's website.", screenshot: shot(1), atMs: 0, chosenBy: "program" },
    { n: 2, url: "https://sample-dental.example/contact", caption: "Followed the link \"Contact\".", screenshot: shot(7), atMs: 11800, chosenBy: "agent" },
  ],
  pages: 2,
  outcome: "phone_or_contact",
  outcomeNote: undefined,
  blockers: [blocker("phone_or_contact", 2, "Call us to book: (555) 010-0142")],
  facts: { newPatients: { value: "Accepting new patients", quote: "Now accepting new patients.", stepN: 1 } },
  providerDomain: undefined,
};

/** An invented clinic whose only way in is a phone number. */
export const SAMPLE_PHONE: PatientJourney = {
  code: "sample-2",
  clinicName: "Sample Family Dental",
  clinicDomain: "family-dental-sample.example",
  city: "Barrie",
  task: SAMPLE_TASK,
  ranOn: "2026-11-29",
  steps: [
    { n: 1, url: "https://family-dental-sample.example/", caption: "Opened the clinic's website.", screenshot: shot(6), atMs: 0, chosenBy: "program" },
    { n: 2, url: "https://family-dental-sample.example/contact", caption: "Followed the link \"Contact\".", screenshot: shot(7), atMs: 9200, chosenBy: "agent", focus: { x: 0.04, y: 0.275, w: 0.2, h: 0.05 } },
    { n: 3, url: "https://family-dental-sample.example/services", caption: "Followed the link \"Services\".", screenshot: shot(8), atMs: 21700, chosenBy: "agent" },
  ],
  pages: 3,
  outcome: "phone_or_contact",
  blockers: [blocker("phone_or_contact", 2, "Call us to book: (555) 010-0199")],
  facts: {},
  sample: true,
};

/** An invented clinic where the agent found no way to book, after the pages every run must check. */
export const SAMPLE_NO_WAY: PatientJourney = {
  code: "sample-3",
  clinicName: "Sample Smile Centre",
  clinicDomain: "smile-centre-sample.example",
  city: "Barrie",
  task: SAMPLE_TASK,
  ranOn: "2026-11-29",
  steps: [
    { n: 1, url: "https://smile-centre-sample.example/", caption: "Opened the clinic's website.", screenshot: shot(9), atMs: 0, chosenBy: "program" },
    { n: 2, url: "https://smile-centre-sample.example/visit", caption: "Followed the link \"Visit us\".", screenshot: shot(10), atMs: 8800, chosenBy: "agent" },
    { n: 3, url: "https://smile-centre-sample.example/contact", caption: "Followed the link \"Contact\".", screenshot: shot(11), atMs: 17300, chosenBy: "program" },
  ],
  pages: 3,
  outcome: "no_way",
  blockers: [blocker("no_booking_control", 3, "No link or button with words such as book, appointment or schedule on the 3 pages opened")],
  facts: {},
  visibility: { recommended: 1, asked: 6, testedOn: "2026-11-22" },
  sample: true,
};

/** An invented clinic whose run could not be completed: no outcome, no clip, one plain line. */
export const SAMPLE_INCOMPLETE: IncompleteRun = {
  code: "sample-incomplete",
  clinicName: "Sample Riverside Dental",
  clinicDomain: "riverside-dental-sample.example",
  city: "Barrie",
  ranOn: "2026-11-29",
  reason: INCONCLUSIVE_REASON.bot_check,
  visibility: { recommended: 2, asked: 6, testedOn: "2026-11-22" },
  sample: true,
};

/** Invented counts for one city episode. */
export const SAMPLE_COUNTS: EpisodeCounts = {
  task: SAMPLE_TASK,
  city: "Barrie",
  ranOn: "2026-11-29",
  tested: 32,
  byOutcome: { booking_step: 7, request_form: 9, needs_login: 3, phone_or_contact: 9, no_way: 4 },
  notTested: 3,
  clinicNames: ["Sample Dental Studio", "Sample Family Dental", "Sample Smile Centre", "Sample Riverside Dental"],
  sample: true,
};
