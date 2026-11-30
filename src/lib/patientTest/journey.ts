/**
 * The AI Patient Test ("Can AI book you?"): the shapes every picture of a run
 * is drawn from. The runner and its tables fill them; the clip player, the
 * outcome mark, the city episode and the site section only read them.
 *
 * A journey is one AI browsing agent, one patient task, one run on one clinic's
 * own website (and its booking provider's public page). It never shows another
 * clinic's website.
 */

/** The one neutral outcome of a run. Words for each are in `words.ts`. */
export type Outcome = "booking_step" | "request_form" | "phone_only" | "no_way";
export const OUTCOMES: Outcome[] = ["booking_step", "request_form", "phone_only", "no_way"];

export type Vertical = "dental" | "family" | "medspa";

export interface PatientTask {
  id: string;
  vertical: Vertical;
  /** What the patient asks, word for word, e.g. "I have a toothache. Find a time this Saturday morning at this clinic." */
  text: string;
}

export interface JourneyStep {
  /** 1-based, in the order the agent took them. */
  n: number;
  /** The page the step happened on: the clinic's own site or its booking provider's public page. */
  url: string;
  /** One plain sentence for the clip, e.g. "Opened the clinic's home page." */
  caption: string;
  /** Storage path or URL of the screenshot taken at this step. */
  screenshot: string;
  /** Milliseconds since the run started. */
  atMs: number;
  /** Where the agent clicked or looked, as fractions of the screenshot (0 to 1), when known. */
  focus?: { x: number; y: number; w: number; h: number };
}

/** Something that stopped or slowed the agent, with the step that shows it. */
export interface Blocker {
  text: string;
  stepN: number;
  /** A quote or a short description of what is on the page at that step. */
  evidence: string;
}

/** A fact the agent found, with the step it was found on. Absent when not found. */
export interface FoundFact {
  value: string;
  stepN: number;
}

export interface PatientJourney {
  /** The unguessable clip code (/c/CODE). */
  code: string;
  clinicName: string;
  /** The clinic's own website domain, e.g. "example-dental.ca". */
  clinicDomain: string;
  city: string;
  task: PatientTask;
  /** ISO date of the run (YYYY-MM-DD). */
  ranOn: string;
  steps: JourneyStep[];
  outcome: Outcome;
  /** Stored in full; a clip shows the first three. */
  blockers: Blocker[];
  facts: { hours?: FoundFact; newPatients?: FoundFact; insurance?: FoundFact; emergency?: FoundFact };
  /** The clinic's AI visibility result, when it has one: how many of the answers recommended it. */
  visibility?: { recommended: number; asked: number; testedOn: string };
  /** The raw screen recording of the run, when the runner made one. */
  recording?: string;
  /** True for invented sample journeys; every picture of one is labelled "Sample". */
  sample?: boolean;
}

/** The counts for one city episode: real counts from one run of one task in one city. */
export interface EpisodeCounts {
  task: PatientTask;
  city: string;
  ranOn: string;
  tested: number;
  byOutcome: Record<Outcome, number>;
  /** Every clinic name in the run: the episode is refused if any of them appears in its text. */
  clinicNames: string[];
  sample?: boolean;
}

/** The clip shows at most this many blockers. */
export const CLIP_BLOCKERS = 3;
/** The agent's hard limit on pages per clinic; the journey track never draws more dots. */
export const MAX_STEPS = 15;
