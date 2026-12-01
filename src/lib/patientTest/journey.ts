/**
 * The AI Patient Test ("Can AI book you?"): the shapes every picture of a run
 * is drawn from. The runner and its tables fill them; the clip player, the
 * outcome mark, the city episode and the site section only read them.
 *
 * A journey is one AI browsing agent, one patient task, one run on one clinic's
 * own website (and its booking provider's public page). It never shows another
 * clinic's website.
 *
 * The outcomes, their order and their words are the runner's (types.ts): there
 * is one list, and nothing here keeps a second one.
 */
import { LIMITS, OUTCOMES, type BlockerKind, type Outcome } from "./types";

export { OUTCOMES };
export type { BlockerKind, Outcome };

export type Vertical = "dental" | "family" | "medspa";

export interface PatientTask {
  id: string;
  vertical: Vertical;
  /** What the patient asks, word for word, e.g. "I have a toothache. Find a time this Saturday morning at this clinic." */
  text: string;
}

export interface JourneyStep {
  /** 1-based, in the order they were taken. */
  n: number;
  /** The page the step happened on: the clinic's own site or its booking provider's public page. */
  url: string;
  /** One plain sentence, written by the program: "Opened the clinic's website.", 'Followed the link "Contact".' */
  caption: string;
  /** Where the picture taken at this step is served from. The page never builds this address itself. */
  screenshot: string;
  /** Milliseconds since the run started. */
  atMs: number;
  /**
   * Who chose this step: the agent, or the program (the start page, or a page every run must check
   * that the agent had not opened). Absent on a journey stored before this was recorded.
   */
  chosenBy?: "agent" | "program";
  /** Where the agent pressed or looked on this picture, as fractions of it (0 to 1), when known. */
  focus?: { x: number; y: number; w: number; h: number };
}

/** Something that stopped or slowed the agent, with the step that shows it. */
export interface Blocker {
  /** One of the runner's fixed kinds. */
  kind: BlockerKind;
  /** The program's sentence for that kind (BLOCKER_TEXT in types.ts): never written by a model. */
  text: string;
  stepN: number;
  /** Words from the page at that step, or a short description of what the program measured there. */
  evidence: string;
}

/** A fact the agent found, with the step it was found on. Absent when not found. */
export interface FoundFact {
  value: string;
  stepN: number;
  /** The words on the page, when the run kept them. */
  quote?: string;
}

/** The clinic's AI visibility result: how many of the answers recommended it. */
export interface Visibility {
  recommended: number;
  asked: number;
  testedOn: string;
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
  /** Pages the agent opened: what "Found no way to book within N pages" counts. */
  pages: number;
  outcome: Outcome;
  /** Why the run ended there, in the program's own sentence, when it kept one. */
  outcomeNote?: string;
  /** Stored in full; a clip shows the first three. */
  blockers: Blocker[];
  facts: { hours?: FoundFact; newPatients?: FoundFact; insurance?: FoundFact; emergency?: FoundFact };
  visibility?: Visibility;
  /** The booking provider's site, when the agent followed a booking control to it. */
  providerDomain?: string;
  /** The screen recording of the run as a sequence of frames, when the runner made one. */
  frames?: { n: number; atMs: number; src: string }[];
  /** True for invented sample journeys; every picture of one is labelled "Sample". */
  sample?: boolean;
}

/**
 * A run that could not be completed. It has no outcome and no clip: the clinic's page shows its
 * visibility result and one plain line, "We could not complete the booking test on [date]: [reason]."
 */
export interface IncompleteRun {
  code: string;
  clinicName: string;
  clinicDomain: string;
  city: string;
  /** ISO date of the run (YYYY-MM-DD). */
  ranOn: string;
  /** The reason in the few plain words a clinic reads, e.g. "stopped by a bot check" (INCONCLUSIVE_REASON in types.ts). */
  reason: string;
  visibility?: Visibility;
  sample?: boolean;
}

/**
 * The counts for one city episode: real counts from one run of one task in one city.
 * Only clinics with an outcome are "tested"; the others are counted beside them, never among them.
 */
export interface EpisodeCounts {
  task: PatientTask;
  city: string;
  ranOn: string;
  /** Clinics with an outcome: the sum of byOutcome. */
  tested: number;
  byOutcome: Record<Outcome, number>;
  /** Clinics whose run could not be completed. Not part of `tested`. */
  notTested: number;
  /** Every clinic name in the run: the episode is refused if any of them appears in its text. */
  clinicNames: string[];
  sample?: boolean;
}

/** The runner's own counts (episodes.ts), as an episode's counts: the same figures under the names the pictures read. */
export function episodeCountsFrom(
  run: { tested: number; not_tested: number } & Record<Outcome, number>,
  about: Pick<EpisodeCounts, "task" | "city" | "ranOn" | "clinicNames">,
): EpisodeCounts {
  return {
    ...about,
    tested: run.tested,
    byOutcome: Object.fromEntries(OUTCOMES.map((o) => [o, run[o]])) as Record<Outcome, number>,
    notTested: run.not_tested,
  };
}

/** The clip shows at most this many blockers. */
export const CLIP_BLOCKERS = 3;
/** The agent's hard limit on pages per clinic; the journey track never draws more dots. */
export const MAX_STEPS = LIMITS.maxPages;
