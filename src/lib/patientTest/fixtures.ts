/**
 * Invented sample runs for building and checking the pictures of the AI
 * Patient Test before a real run exists. The clinic, its website and every
 * count here are made up; anything drawn from them is labelled "Sample".
 */
import type { EpisodeCounts, PatientJourney, PatientTask } from "./journey";

export const SAMPLE_TASK: PatientTask = {
  id: "dental-toothache-saturday",
  vertical: "dental",
  text: "I have a toothache. Find a time this Saturday morning at this clinic.",
};

const shot = (n: number) => `/c/sample/shot/${n}`;

/** An invented clinic whose booking path an agent can follow to the calendar. */
export const SAMPLE_REACHED: PatientJourney = {
  code: "sample",
  clinicName: "Sample Dental Studio",
  clinicDomain: "sample-dental.example",
  city: "Barrie",
  task: SAMPLE_TASK,
  ranOn: "2026-11-29",
  steps: [
    { n: 1, url: "https://sample-dental.example/", caption: "Opened the clinic's home page.", screenshot: shot(1), atMs: 0 },
    { n: 2, url: "https://sample-dental.example/", caption: "Found a \"Book online\" button in the menu.", screenshot: shot(2), atMs: 6400, focus: { x: 0.848, y: 0.018, w: 0.114, h: 0.068 } },
    { n: 3, url: "https://book.sample-provider.example/sample-dental", caption: "Followed it to the clinic's booking page.", screenshot: shot(3), atMs: 14100, focus: { x: 0.038, y: 0.208, w: 0.418, h: 0.394 } },
    { n: 4, url: "https://book.sample-provider.example/sample-dental", caption: "Chose \"Emergency visit\" as the reason.", screenshot: shot(4), atMs: 23800, focus: { x: 0.038, y: 0.408, w: 0.418, h: 0.097 } },
    { n: 5, url: "https://book.sample-provider.example/sample-dental", caption: "Saw Saturday morning times on the calendar. Stopped here, before choosing one.", screenshot: shot(5), atMs: 31500, focus: { x: 0.672, y: 0.27, w: 0.094, h: 0.272 } },
  ],
  outcome: "booking_step",
  blockers: [
    { text: "Saturday hours are only on the booking page, not on the website.", stepN: 3, evidence: "The website's hours list Monday to Friday; the booking calendar shows Saturday 9:00 to 1:00." },
  ],
  facts: {
    hours: { value: "Monday to Friday 8:00 to 6:00; Saturday 9:00 to 1:00 on the booking calendar", stepN: 5 },
    newPatients: { value: "Accepting new patients", stepN: 1 },
    emergency: { value: "Emergency visits offered", stepN: 4 },
  },
  visibility: { recommended: 0, asked: 6, testedOn: "2026-11-22" },
  sample: true,
};

/** The same invented clinic one month earlier, before its booking link was added to the menu: the "before" of a re-test. */
export const SAMPLE_REACHED_BEFORE: PatientJourney = {
  ...SAMPLE_REACHED,
  code: "sample-before",
  ranOn: "2026-10-29",
  steps: [
    { n: 1, url: "https://sample-dental.example/", caption: "Opened the clinic's home page.", screenshot: shot(1), atMs: 0 },
    { n: 2, url: "https://sample-dental.example/contact", caption: "Opened the Contact page: a phone number, no booking link.", screenshot: shot(7), atMs: 11800 },
  ],
  outcome: "phone_only",
  blockers: [{ text: "The only way to book is by phone.", stepN: 2, evidence: "The Contact page says \"Call us to book\" and shows a phone number." }],
  facts: { newPatients: { value: "Accepting new patients", stepN: 1 } },
};

/** An invented clinic where the agent found no way to book. */
export const SAMPLE_NO_WAY: PatientJourney = {
  code: "sample-2",
  clinicName: "Sample Family Dental",
  clinicDomain: "family-dental-sample.example",
  city: "Barrie",
  task: SAMPLE_TASK,
  ranOn: "2026-11-29",
  steps: [
    { n: 1, url: "https://family-dental-sample.example/", caption: "Opened the clinic's home page.", screenshot: shot(6), atMs: 0 },
    { n: 2, url: "https://family-dental-sample.example/contact", caption: "Opened the Contact page: a phone number and a map, no booking link.", screenshot: shot(7), atMs: 9200 },
    { n: 3, url: "https://family-dental-sample.example/services", caption: "Looked for emergency care or online booking on the Services page. Found neither.", screenshot: shot(8), atMs: 21700 },
  ],
  outcome: "no_way",
  blockers: [
    { text: "No booking link or request form anywhere on the site.", stepN: 2, evidence: "The Contact page shows only a phone number and an address." },
    { text: "Hours are in an image the agent could not read.", stepN: 1, evidence: "The hours on the home page are a picture with no text version." },
    { text: "Nothing says whether emergency visits are offered.", stepN: 3, evidence: "The Services page lists cleanings, fillings and whitening only." },
  ],
  facts: {},
  sample: true,
};

/** Invented counts for one city episode. */
export const SAMPLE_COUNTS: EpisodeCounts = {
  task: SAMPLE_TASK,
  city: "Barrie",
  ranOn: "2026-11-29",
  tested: 32,
  byOutcome: { booking_step: 7, request_form: 9, phone_only: 11, no_way: 5 },
  clinicNames: ["Sample Dental Studio", "Sample Family Dental"],
  sample: true,
};
