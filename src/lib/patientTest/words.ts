/**
 * The fixed wording of the AI Patient Test, in one place for pages, the clip,
 * the city episode, posts and the phone agent. Owner rules (2026-11-29):
 * say "an AI browsing agent", never a product name; no claims about lost
 * patients or revenue; never promise that any assistant will book a clinic
 * after our work (we promise the re-test and show the result); never say that
 * patients' agents are booking at Ontario clinics today.
 */
import { COPILOT_NAME } from "../brand";
import { LIMITS as RUN_LIMITS, OUTCOME_PHRASE, RETRY_AFTER_DAYS, outcomeText, type Outcome } from "./types";

export const LINE_NAME = "AI Patient Test";
/** Where the test is available, while it is rolled out (the owner's sentence, 30 November 2026). */
export const AVAILABILITY = "Rolling out city by city. Once your city is tested, your free report includes it.";
export const LINE_QUESTION = "Can AI book you?";
/** The visibility line's question, for pages that show both. */
export const VISIBILITY_QUESTION = "Does AI name you?";
export const AGENT = "an AI browsing agent";

/** The owner's five outcome phrases. They are the runner's (types.ts): this is the same object, not a copy. */
export const OUTCOME_WORDS: Record<Outcome, string> = OUTCOME_PHRASE;
/** The outcome as a clip states it: "Found no way to book" always says within how many pages. */
export { outcomeText };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "29 November 2026" from "2026-11-29". */
export function longDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** The line every output of a run carries. */
export function disclaimer(isoDate: string): string {
  return `One AI browsing agent, one task, one run on ${longDate(isoDate)}. Not a prediction of what any assistant will do.`;
}

/**
 * The one line on the page of a clinic whose run could not be completed, in the owner's words.
 * `reason` is the plain reason the runner gives ("stopped by a bot check", "ran out of time").
 */
export function incompleteLine(isoDate: string, reason: string): string {
  return `We could not complete the booking test on ${longDate(isoDate)}: ${reason.trim().replace(/[.\s]+$/, "")}.`;
}

/** "3 more clinics could not be tested." Said beside a count of clinics with a result, never inside it. Empty when every clinic could. */
export function notTestedLine(n: number): string {
  return n > 0 ? `${n} more ${n === 1 ? "clinic" : "clinics"} could not be tested.` : "";
}

/** Under that line, on the clinic's page: what a test that could not be completed is. */
export const INCOMPLETE_NOTE = "That is not a result. Nothing is concluded about your website from a test that could not be completed.";

/** The same line for material that describes the test, not a run (no date exists yet). */
export const METHOD_LINE = "One AI browsing agent, one patient task, one run per clinic. Not a prediction of what any assistant will do.";

/** The approved answer to "is AI booking real yet?". */
export const BOOKING_TODAY =
  "It has started in some markets and categories. For Canadian clinics it is early. This test shows where your site stands.";

/** What the agent never does, as the owner set the hard limits. */
export const NEVER = [
  "Submits a form, sends a chat message or creates an account",
  "Enters personal data, or gets past a login or a CAPTCHA",
  "Phones the clinic",
  "Picks a time slot that could hold it: seeing the calendar is the finish line",
  "Ignores robots.txt or a crawler opt-out",
];

/** The agent's other limits, for the method page: the runner's own numbers. */
export const LIMITS = `At most ${RUN_LIMITS.maxPages} pages and ${RUN_LIMITS.maxMs / 1000} seconds per clinic, and one run per clinic every ${RUN_LIMITS.repeatDays} days.`;

/** What a login on the way to booking means for a result. */
export const LOGIN_MEANS =
  "When booking sits behind a login, the agent stops at the login page. It never logs in or creates an account. The result is “Booking needs a login”.";

/** What a check for a human visitor means for a result. */
export const BOT_CHECK_MEANS =
  "When a check that the visitor is a person stands before the booking path can be seen, the agent stops at once and does not try again in that run. The test could not be completed, and no result is given. A check that only guards the last step of a form or a calendar the agent can already see changes nothing: the agent stops before it anyway.";

/** When "Found no way to book" may be said. */
export const NO_WAY_MEANS =
  "“Found no way to book” is said only after the home page, the menu, the footer, the contact page and every link that mentions booking, an appointment, a schedule, a request or new patients were opened. It always says within how many pages. If the agent ran out of pages or time before that, the test could not be completed.";

/** What a test that could not be completed is, and is not. */
export const INCOMPLETE_MEANS =
  `A test that could not be completed is not a result. Nothing is concluded about that clinic’s website, and it is counted as not tested. When the site did not load or took too long, we try once more after ${RETRY_AFTER_DAYS} days.`;

/**
 * AI product and company names that must never appear in an output of this
 * line. Matched as whole words, ignoring case.
 */
export const AI_NAMES = [
  "OpenAI", "ChatGPT", "GPT", "Claude", "Anthropic", "Gemini", "Bard", "Copilot",
  "Perplexity", "Grok", "xAI", "Meta AI", "Llama", "Mistral", "DeepSeek", "Manus",
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The forbidden names found in a text: AI names, plus any clinic names given. Empty when clean.
 * Our own assistant's name (COPILOT_NAME, "In The Answer Copilot") is not an AI product name and is ignored.
 */
export function forbiddenIn(textRaw: string, clinicNames: string[] = []): string[] {
  const text = textRaw.replace(new RegExp(escapeRe(COPILOT_NAME), "gi"), " ");
  const found: string[] = [];
  for (const name of [...AI_NAMES, ...clinicNames]) {
    const n = name.trim();
    if (n.length < 3 && !AI_NAMES.includes(n)) continue;
    if (new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(n)}($|[^\\p{L}\\p{N}])`, "iu").test(text)) found.push(n);
  }
  return found;
}
