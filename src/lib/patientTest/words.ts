/**
 * The fixed wording of the AI Patient Test, in one place for pages, the clip,
 * the city episode, posts and the phone agent. Owner rules (2026-11-29):
 * say "an AI browsing agent", never a product name; no claims about lost
 * patients or revenue; never promise that any assistant will book a clinic
 * after our work (we promise the re-test and show the result); never say that
 * patients' agents are booking at Ontario clinics today.
 */
import { COPILOT_NAME } from "../brand";
import type { Outcome } from "./journey";

export const LINE_NAME = "AI Patient Test";
export const LINE_QUESTION = "Can AI book you?";
/** The visibility line's question, for pages that show both. */
export const VISIBILITY_QUESTION = "Does AI name you?";
export const AGENT = "an AI browsing agent";

export const OUTCOME_WORDS: Record<Outcome, string> = {
  booking_step: "Reached the booking step",
  request_form: "Reached a request form",
  phone_only: "Phone only",
  no_way: "Found no way to book",
};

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

/** The agent's other limits, for the method page. */
export const LIMITS = "At most 15 pages and 90 seconds per clinic, and one run per clinic every 30 days.";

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
