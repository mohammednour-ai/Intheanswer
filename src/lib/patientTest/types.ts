/**
 * The AI Patient Test: the shapes a run is made of.
 *
 * One AI browsing agent, one patient task, one run on one clinic's own website
 * (and at most its booking provider's public page). These are the runner's own
 * types. They mirror the shapes agreed for the pictures (outcome, step,
 * blocker, fact) so the two can be joined later; nothing here imports the
 * picture files.
 */

/**
 * The one neutral outcome of a run (owner's decision of 30 November 2026), from
 * the most favourable to the clinic to the least. A run's outcome is the most
 * favourable thing actually seen on the pages it opened; a page that could be
 * read two ways gets the more favourable reading.
 */
export type Outcome = "booking_step" | "request_form" | "needs_login" | "phone_or_contact" | "no_way";
export const OUTCOMES: Outcome[] = ["booking_step", "request_form", "needs_login", "phone_or_contact", "no_way"];

/** The owner's five phrases, word for word. */
export const OUTCOME_PHRASE: Record<Outcome, string> = {
  booking_step: "Reached the booking step",
  request_form: "Reached a request form",
  needs_login: "Booking needs a login",
  phone_or_contact: "Phone or contact form only",
  no_way: "Found no way to book",
};

/** The outcome as a clip or a page states it. "Found no way to book" always says how far the agent looked. */
export function outcomeText(outcome: Outcome, pages: number): string {
  return outcome === "no_way" ? `${OUTCOME_PHRASE.no_way} within ${pages} ${pages === 1 ? "page" : "pages"}` : OUTCOME_PHRASE[outcome];
}

/**
 * How a run ended.
 *   done          it has an outcome: the run is conclusive
 *   inconclusive  nothing may be concluded; `reasonKind` says why
 *   not_allowed   robots.txt keeps our crawler off the start page: nothing was opened
 *   failed        an error on our side
 *   refused       a rule stopped it before anything was requested (switch off, test mode, opt-out, 30 days, spend cap): no run is stored
 */
export type RunStatus = "done" | "inconclusive" | "not_allowed" | "failed" | "refused";

/**
 * Why a run is inconclusive, and the words for the clinic's own page
 * ("We could not complete the booking test on [date]: [reason].").
 */
export const INCONCLUSIVE_REASON = {
  bot_check: "stopped by a bot check",
  site_error: "the site did not load",
  timeout: "the site took too long to answer",
  ran_out_of_time: "ran out of time",
  sends_data: "part of the site works only by sending data, and our agent sends nothing",
  blocked_link: "a booking link leads somewhere our agent may not go",
  model: "an error on our side",
} as const;
export type ReasonKind = keyof typeof INCONCLUSIVE_REASON;
export const REASON_KINDS = Object.keys(INCONCLUSIVE_REASON) as ReasonKind[];

/** The kinds a second try may fix. One retry after 7 days is allowed for these, and for nothing else. */
export const RETRY_KINDS: ReasonKind[] = ["site_error", "timeout"];
export const RETRY_AFTER_DAYS = 7;

export interface PatientTask {
  id: string;
  sector: string;
  /** What the patient asks, word for word. */
  text: string;
}

export interface Step {
  /** 1-based, in the order taken. */
  n: number;
  url: string;
  title: string;
  /** One plain sentence, written by the program. */
  caption: string;
  action: "open" | "follow" | "press";
  /** The words on the control that was pressed. */
  pressed: string | null;
  /**
   * Who chose this step: the agent (the model picked it from the list), or the program (the start
   * page, or a page every run must check that the agent had not opened).
   */
  chosenBy: "agent" | "program";
  /** Storage reference of the JPEG taken at this step, when one could be taken. */
  screenshot: string | null;
  /** Milliseconds since the run started. */
  atMs: number;
  httpStatus: number | null;
}

/** Something that stopped or slowed the agent. The kinds are fixed, and so is the sentence for each. */
export const BLOCKER_TEXT = {
  login_required: "Booking asks for an account or a login before any times are shown.",
  bot_check: "A check that the visitor is a person stood before the booking path.",
  robots_disallowed: "The site's robots.txt does not allow our crawler on a page on the way to booking, so the agent did not open it.",
  provider_disallows_crawlers: "The booking provider's robots.txt does not allow crawlers, so the agent did not open the booking page.",
  provider_opted_out: "The booking page is on a site that asked our crawler to stay away, so the agent did not open it.",
  leaves_site: "A booking control leads to another site that the agent may not open.",
  phone_or_contact: "The site gives a phone number or a general contact form, and no way to book or to ask for a time online.",
  form_only: "The only way to ask for an appointment online is a form to fill in and send.",
  download_form: "A form for patients is a file to download, not a page.",
  no_booking_control: "The agent found no link or button about booking or appointments on the pages it opened.",
  page_error: "A page on the way did not load.",
  sends_data: "A page tried to send data. The agent sends nothing, so that request was cancelled.",
  time_limit: "The agent used all of its time.",
  page_limit: "The agent opened as many pages as it may.",
} as const;
export type BlockerKind = keyof typeof BLOCKER_TEXT;

export interface Blocker {
  kind: BlockerKind;
  /** BLOCKER_TEXT[kind]: never written by the model. */
  text: string;
  stepN: number;
  /** Words from the page at that step, or a short description of what the program measured there. */
  evidence: string;
}

export type FactKind = "hours" | "new_patients" | "insurance" | "emergency";
export const FACT_KINDS: FactKind[] = ["hours", "new_patients", "insurance", "emergency"];

/** A fact the agent found. `quote` is on the page word for word; `value` is the model's short reading of it. */
export interface Fact {
  value: string;
  quote: string;
  stepN: number;
}

/** A request the agent's browser tried to make that is not a plain page view. It was cancelled. */
export interface CancelledRequest {
  stepN: number;
  method: string;
  host: string;
  path: string;
  /** document, xhr, fetch, ping, form, websocket, other */
  type: string;
  /** False for analytics and the like: a cancelled one of those hides no booking tool. */
  counts: boolean;
}

export interface Frame {
  n: number;
  atMs: number;
  file: string;
}

/**
 * A page or control every run must check before it may say "phone or contact form only" or "found
 * no way to book": the contact page, and every link or button whose words mention booking, an
 * appointment, a schedule, a request, new patients or the patient portal.
 */
export interface MustCheck {
  label: string;
  /** Why it is on the list. */
  why: "booking" | "contact" | "portal";
  /** opened: the agent or the program opened or pressed it. refused: our rules kept the agent out. pending: a limit ended the run first. */
  state: "opened" | "refused" | "pending";
  by: "agent" | "program" | null;
}

export interface RunResult {
  /** Null when the run was refused before it started. */
  runId: string | null;
  status: RunStatus;
  outcome: Outcome | null;
  /** Inconclusive runs only: why. */
  reasonKind: ReasonKind | null;
  /** Why it ended as it did, in one sentence written by the program. */
  reason: string;
  capped: "pages" | "time" | null;
  website: string;
  domain: string;
  providerDomain: string | null;
  task: PatientTask;
  steps: Step[];
  blockers: Blocker[];
  facts: Partial<Record<FactKind, Fact>>;
  cancelled: CancelledRequest[];
  frames: Frame[];
  mustCheck: MustCheck[];
  pages: number;
  durationMs: number;
  costUsd: number;
  model: string | null;
}

/** The limits of one run. Tests pass smaller ones; nothing else may raise them. */
export interface Limits {
  /** Steps the agent may take, each one a page opened or a control pressed. */
  maxPages: number;
  /** A hard timer on the whole run. */
  maxMs: number;
  /** Days before the same clinic may be run again. */
  repeatDays: number;
  /** At least this long between two pages we open, as the crawler page promises. */
  minGapMs: number;
  /** How long one page may take to load. */
  pageTimeoutMs: number;
  /** Frames kept of the screen recording. */
  maxFrames: number;
}

export const LIMITS: Limits = {
  maxPages: 15,
  maxMs: 90_000,
  repeatDays: 30,
  minGapMs: 2_500,
  pageTimeoutMs: 20_000,
  maxFrames: 60,
};

/** No limit may be loosened past the owner's: a test or a caller can only tighten them. */
export function limitsWith(over: Partial<Limits> = {}): Limits {
  return {
    maxPages: Math.min(over.maxPages ?? LIMITS.maxPages, LIMITS.maxPages),
    maxMs: Math.min(over.maxMs ?? LIMITS.maxMs, LIMITS.maxMs),
    repeatDays: Math.max(over.repeatDays ?? LIMITS.repeatDays, LIMITS.repeatDays),
    minGapMs: over.minGapMs ?? LIMITS.minGapMs,
    pageTimeoutMs: Math.min(over.pageTimeoutMs ?? LIMITS.pageTimeoutMs, LIMITS.pageTimeoutMs),
    maxFrames: Math.min(over.maxFrames ?? LIMITS.maxFrames, LIMITS.maxFrames),
  };
}

/** Page text kept per step, for the model and for checking quotes. */
export const TEXT_KEPT = 20_000;
/** Page text shown to the model per step. */
export const TEXT_SHOWN = 9_000;
/** Controls shown to the model per step. */
export const CONTROLS_SHOWN = 60;
