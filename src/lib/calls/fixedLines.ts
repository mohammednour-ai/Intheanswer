import { REPORT_CREDIT, TIERS, offeredTo, spokenPrice, tierIncludes, type Switches, type TierKey } from "../offer";
import { priceNote } from "../env";
import type { TeaserData } from "../reports/types";
import { FIXES } from "../reports/fullReport";
import { speakablePhone } from "./phone";

/**
 * Fixed lines: every number the phone assistant says.
 *
 * Owner rule of 29 November 2026: the model never rephrases a number. A
 * result, a count, a price, a term, a date, a review figure or a phone number
 * is spoken only as a sentence the program wrote from stored data. The model
 * is shown those sentences with a key each, and asks for one by its key; the
 * engine speaks it word for word, in front of the model's own words. The
 * model's own words are checked, and a sentence of its own that states a
 * number or a result is not spoken (`ownWords`).
 *
 * Why: on two simulated calls the model was given "recommended in 1 of 6,
 * listed only in 1" and said "came up in one of the six and was not
 * recommended in any" and "showed up in one of the six, and was recommended
 * there". Both are wrong, and the after-call review can only say so once the
 * clinic has already heard it.
 */

export interface FixedLine {
  key: string;
  /** The sentence as it is spoken, word for word. */
  say: string;
  /** For the model only: when this line is the one to use. Never spoken. */
  when?: string;
}

export const MAX_FIXED_PER_TURN = 2;

// ---------------------------------------------------------------------------
// Telling a number from talk
// ---------------------------------------------------------------------------

const CARDINAL =
  /\b(?:zero|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|dozen|percent|per cent|half|twice|triple)\b|\bdouble\b(?![- ]check)/i;
/** "one" is a number in "one of the six" and "in one answer", and only a word in "one moment" or "that one". */
const ONE_AS_NUMBER =
  /\b(?:in|only|just|exactly|about|at least|at most|of|every|within) one\b|\bone (?:of|out of|in (?:\d|two|three|four|five|six|seven|eight|nine|ten)|answer|page|finding|gap|clinic|review|star|dollar|month|week|day|hour|year|business)s?\b|\bnone\b/i;

/** Any number at all, digits or words: used to decide which of OUR lines must be fixed lines. */
export function hasNumber(text: string): boolean {
  return /\d/.test(text) || CARDINAL.test(text) || /(?<!\bno )\bone\b/i.test(text) || /\bnone\b/i.test(text);
}

/** A number as the model might say one in its own words. Everyday uses of "one" are let through. */
function saysNumber(sentence: string): boolean {
  return /\d/.test(sentence) || CARDINAL.test(sentence) || ONE_AS_NUMBER.test(sentence);
}

const RESULT_WORD = /\b(?:recommend(?:ed|s|ing)?|named|listed|mention(?:ed|s)?|cited|(?:came|come|comes|showed|show|shows|turned|turn|turns) up|appear(?:ed|s)?)\b/i;
const HOW_MANY = /\b(?:any|no|not|never|all|every|each|both|neither|most|some|several|few|many|once|only|always)\b|n['’]t\b/i;
/** "No one can guarantee what an assistant will recommend": the honest disclaimer, not a result. */
const DISCLAIMS = /\b(?:no one|nobody|can't|cannot|can not|couldn't|could not|unable to|not able to|do not|don't|won't|will not|never|impossible to)\b[^,;]*\b(?:promise|guarantee|say|predict|tell|know|be sure|be certain|control)\b/i;

/** The booking test's result in other words: "an agent couldn't book on your site", "there is no way to book online". */
const BOOKING_WORD = /\bbook(?:s|ed|ing|ings)?\b/i;
const ABOUT_THE_SITE = /\b(?:site|website|web ?page|pages?|online|agent)\b/i;

/** A sentence that says how a clinic did: a result word with a count, a "not" or an "any" beside it. */
function saysResult(sentence: string): boolean {
  if (DISCLAIMS.test(sentence)) return false;
  if (RESULT_WORD.test(sentence) && HOW_MANY.test(sentence)) return true;
  return BOOKING_WORD.test(sentence) && ABOUT_THE_SITE.test(sentence) && HOW_MANY.test(sentence);
}

export interface OwnWords {
  /** What is left of the model's line once every sentence with a number or a result is taken out. May be empty. */
  kept: string;
  /** The sentences taken out, as the model wrote them. */
  dropped: string[];
  /** What the dropped sentences were about, to choose a fixed line when the model chose none. */
  about: { result: boolean; money: boolean };
}

/**
 * The model's own words, without any sentence that states a number or a
 * result. Those are said only as fixed lines; a model sentence that tries is
 * simply not spoken, and the rest of the line is.
 */
export function ownWords(text: string): OwnWords {
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const sentence of text.split(/(?<=[.?!])\s+/).map((s) => s.trim()).filter(Boolean)) {
    (saysNumber(sentence) || saysResult(sentence) ? dropped : kept).push(sentence);
  }
  const all = dropped.join(" ");
  return {
    kept: kept.join(" "),
    dropped,
    about: { result: RESULT_WORD.test(all) && !BOOKING_WORD.test(all), money: /\b(?:dollars?|price[ds]?|cost[s]?|fee[s]?|a month|monthly|setup|cad)\b|\$/i.test(all) },
  };
}

// ---------------------------------------------------------------------------
// Writing the lines
// ---------------------------------------------------------------------------

/** A written line as a voice should say it. */
export function spoken(text: string): string {
  return text
    .replace(/\b(\d[\d,.]*)\s*CAD\b/g, "$1 dollars")
    .replace(/\bintheanswer\.ca\b/gi, "intheanswer dot c a")
    .replace(/\s+/g, " ")
    .trim();
}

const STATUS_WORD: Record<string, string> = { recommended: "recommended", listed_only: "listed only", not_named: "not named" };
const list = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const sentence = (s: string) => (/[.?!]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/** The free report as fixed lines: the headline with all three counts, each question, each finding. */
export function teaserFixed(d: TeaserData): FixedLine[] {
  const { recommended: r, listedOnly: l, total: t } = d.score;
  const name = d.clinic.name;
  const out: FixedLine[] = [
    {
      key: "headline",
      when: "the headline result of the report; say it first, before any other fact",
      say: `Out of the ${t} questions we asked, ${name} was recommended in ${r}, listed only in ${l}, and not named in ${t - r - l}.`,
    },
    {
      key: "result_words",
      when: "they ask what recommended, listed only or not named means",
      say: "Each question has one of three results. Recommended means the assistant put the clinic forward as an option. Listed only means it mentioned or cited the clinic without recommending it. Not named means the clinic did not appear in the answer.",
    },
    {
      key: "test",
      when: "they ask how or when the test was done",
      say: `On ${d.test.date} we asked ${d.test.assistant}, with web search on, ${d.test.questionCount} questions a patient in ${d.clinic.city} might ask when looking for a ${d.sector.patientNoun}.`,
    },
  ];
  for (const row of d.rows) {
    const others = row.namedInstead.length
      ? `${row.status === "recommended" ? "The answer also recommended" : "The answer recommended"} ${list(row.namedInstead)}.`
      : row.status === "recommended" ? "It recommended no other clinic." : "It recommended no clinic by name.";
    out.push({
      key: `q${row.questionIndex + 1}`,
      when: `question ${row.questionIndex + 1} and its result`,
      say: `Question ${row.questionIndex + 1} was: "${row.question}" The result for ${name} was ${STATUS_WORD[row.status]}. ${others}`,
    });
  }
  const shown = ["none", "one", "two", "three", "four"][d.findings.length] ?? String(d.findings.length);
  out.push({
    key: "findings_count",
    when: "how many gaps were found on the website, and how many the free report shows",
    say: `We read ${d.pagesRead} pages on ${d.clinic.domain} and found ${d.findingsTotal} gaps. The free report shows the ${shown} most concrete, and the full report covers every one with its fix.`,
  });
  d.findings.forEach((f, i) => {
    out.push({ key: `finding${i + 1}`, when: `website finding ${i + 1}: ${f.title}`, say: `Website finding ${i + 1}: ${sentence(f.title)} ${sentence(f.text)}` });
    const fix = FIXES[f.checkKey];
    if (fix) out.push({ key: `finding${i + 1}_fix`, when: `what the full report gives for finding ${i + 1}`, say: `For that finding, the full report gives this: ${sentence(fix)}` });
  });
  out.push({ key: "limits", when: "the limits of the test", say: `The limits of the test: ${sentence(d.limits)}` });
  return out;
}

/** Any other report (full, monthly, retest): its stored lines, each under a key, word for word. */
export function reportFixed(lines: string[]): FixedLine[] {
  return lines.map((l, i) => ({ key: `r${i + 1}`, say: spoken(l) }));
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The plans this clinic can still be offered: a price line each, and what each includes. */
export function offerFixed(has: string | null, s: Switches): { fixed: FixedLine[]; plain: string[] } {
  const fixed: FixedLine[] = [];
  const plain: string[] = [];
  const offered = offeredTo(has);
  for (const k of offered) {
    const t = TIERS[k as TierKey];
    fixed.push({
      key: `price_${k}`,
      when: `the price and term of ${t.inSentence}`,
      say:
        t.purchase === "quote" ? `${cap(t.inSentence)} is ${spokenPrice(k)}. It is never priced on a call.`
        : t.kind === "one_time" ? `${cap(t.inSentence)} cost ${spokenPrice(k)}.`
        : `${cap(t.inSentence)} is ${spokenPrice(k)}.`,
    });
    const items = tierIncludes(k, s).map((x) => x.charAt(0).toLowerCase() + x.slice(1).replace(/\.$/, ""));
    const includes = `${cap(t.inSentence)} ${t.kind === "one_time" ? "include" : "includes"}: ${items.length > 1 ? `${items.slice(0, -1).join("; ")}; and ${items[items.length - 1]}` : items.join("")}.`;
    if (hasNumber(includes)) fixed.push({ key: `includes_${k}`, when: `what ${t.inSentence} ${t.kind === "one_time" ? "include" : "includes"}`, say: spoken(includes) });
    else plain.push(`${t.summary} ${includes}`);
  }
  if (offered.length) {
    fixed.push({ key: "tax", when: "whether tax is added", say: priceNote() });
    if (!has) {
      fixed.push({
        key: "credit",
        when: "the report credit (a published term, not a discount)",
        say: `If you start a monthly plan within ${REPORT_CREDIT.days} days of buying the full report, the ${REPORT_CREDIT.cents / 100} dollars you paid for it is credited to your first month.`,
      });
    }
  }
  return { fixed, plain };
}

/** Lines of ours with no key yet: the ones that carry a number get one, the rest stay background the model may put in its own words. */
export function split(lines: string[], prefix: string): { fixed: FixedLine[]; plain: string[] } {
  const fixed: FixedLine[] = [];
  const plain: string[] = [];
  for (const l of lines) {
    if (hasNumber(l)) fixed.push({ key: `${prefix}${fixed.length + 1}`, say: spoken(l) });
    else plain.push(l);
  }
  return { fixed, plain };
}

/** Approved answers that carry a number are said as written; the others may be put in the model's words, as before. */
export function answerFixed(answers: { key?: string; question: string; answer: string }[]): { fixed: FixedLine[]; plain: { question: string; answer: string }[] } {
  const fixed: FixedLine[] = [];
  const plain: { question: string; answer: string }[] = [];
  answers.forEach((a, i) => {
    if (hasNumber(a.answer)) fixed.push({ key: `answer_${a.key ?? i + 1}`, when: `they say: "${a.question}"`, say: spoken(a.answer) });
    else plain.push({ question: a.question, answer: a.answer });
  });
  return { fixed, plain };
}

/**
 * The AI Patient Test ("Can AI book you?") as the assistant says it: the outcome as one fact, with
 * its date, in a sentence fixed for each of the five outcomes (owner's list of 30 November 2026).
 * It is always "an AI browsing agent", never a product name, and never a word about lost patients
 * or revenue. Every one ends with what the run was and was not.
 */
export interface PatientTestResult {
  outcome: string;
  /** The day of the run, written out ("November 30, 2026"). */
  date: string;
  /** Pages the agent opened. */
  pages: number;
}

export const PATIENT_TEST_SPOKEN: Record<string, (r: PatientTestResult) => string> = {
  booking_step: () => "It reached the booking step: the last step before a booking would be made. It picked no time and sent nothing.",
  request_form: () => "It reached a request form, and went no further. It filled in nothing and sent nothing.",
  needs_login: () => "It found that booking needs a login. It does not log in or create an account, so it stopped there.",
  phone_or_contact: () => "It found a phone number or a contact form only: no way to book or to ask for a time online.",
  no_way: (r) => `It found no way to book within ${r.pages} ${r.pages === 1 ? "page" : "pages"}.`,
};

const PATIENT_TEST_WAS = "That was one AI browsing agent, one task and one run. It is not a prediction of what any assistant will do.";

/** The approved answer to "is AI booking real yet?". We never say that patients' agents are booking at Ontario clinics today. */
export const BOOKING_TODAY_SPOKEN = "It has started in some markets and categories. For Canadian clinics it is early. This test shows where your site stands.";
/** The same answer for a caller whose clinic has no booking test result: there is no "this test" to point to. */
export const BOOKING_TODAY_GENERAL = "It has started in some markets and categories. For Canadian clinics it is early. Our booking test shows where a clinic's website stands.";

/**
 * The approved answer, on every call. It is the only answer to that question: the engine says it
 * whenever the caller asks (see `asksIfBookingIsReal`), whatever the model wrote.
 */
export function bookingTodayFixed(hasResult: boolean): FixedLine {
  return {
    key: "booking_today",
    when: 'they ask "is AI booking real yet?", or whether patients or their AI agents book appointments this way today',
    say: hasResult ? BOOKING_TODAY_SPOKEN : BOOKING_TODAY_GENERAL,
  };
}

const AI_WORD = "(?:ai|a\\.i\\.|agents?|assistants?|bots?|robots?|chatbots?|chatgpt)";
const AI_AND_BOOKING = new RegExp(`\\b${AI_WORD}\\b[^.?!]*\\bbook(?:s|ed|ing|ings)?\\b|\\bbook(?:s|ed|ing|ings)?\\b[^.?!]*\\b${AI_WORD}\\b`, "i");
const IS_IT_REAL = /\b(?:real|really|yet|already|today|now|nowadays|actually|happening|true|these days|a thing)\b/i;

/** Did the caller just ask whether AI booking is real yet, in whatever words? */
export function asksIfBookingIsReal(heard: string): boolean {
  return AI_AND_BOOKING.test(heard) && IS_IT_REAL.test(heard);
}

/** The patient-test lines for a clinic that has a result. An outcome we have no sentence for is not said at all. */
export function patientTestFixed(r: PatientTestResult | null | undefined): FixedLine[] {
  const what = r ? PATIENT_TEST_SPOKEN[r.outcome] : undefined;
  if (!r || !what) return [];
  return [
    {
      key: "patient_test",
      when: "the result of the booking test on their website: one fact, with its date",
      say: `On ${r.date} we gave one AI browsing agent one patient task on your website. ${what(r)} ${PATIENT_TEST_WAS}`,
    },
  ];
}

export function contactFixed(c: { ownerName: string; phone: string; email: string }): FixedLine {
  return { key: "contact", when: "they want to reach a person themselves", say: `You can reach ${c.ownerName} at ${speakablePhone(c.phone)}, or by email at ${c.email}.` };
}

/**
 * Review figures. Google Maps ratings are never stored (Maps Platform terms),
 * so there is a figure to say only for a clinic that connected its own
 * Business Profile; for every other clinic the line says where to see them.
 */
export function reviewsFixed(snapshot: { total: number; average: number | null; date: string } | null): FixedLine {
  return snapshot
    ? {
        key: "reviews",
        when: "they ask about their reviews or rating",
        say: `When we read your Google Business Profile on ${snapshot.date}, it had ${snapshot.total} reviews${snapshot.average != null ? `, with an average rating of ${snapshot.average}` : ""}.`,
      }
    : {
        key: "reviews",
        when: "they ask about their reviews or rating",
        say: "Your rating and your review count are shown live in your web report, straight from Google. I do not read them out on a call.",
      };
}
