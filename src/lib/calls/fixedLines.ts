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
/** About 25 seconds of speech. A second fixed line that would take a turn past it waits for the next turn. */
export const MAX_FIXED_CHARS = 460;

/** The keys that fit in one turn: the first always, a second only while the two stay short. */
export function fitInOneTurn(keys: string[], say: (key: string) => string): string[] {
  let out = keys;
  while (out.length > 1 && out.map(say).join(" ").length > MAX_FIXED_CHARS) out = out.slice(0, -1);
  return out;
}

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
  /** What is left of the model's line once every sentence with a number, a result or a description of our services is taken out. May be empty. */
  kept: string;
  /** The sentences taken out, as the model wrote them. */
  dropped: string[];
  /** What the dropped sentences were about, to choose a fixed line when the model chose none. */
  about: { result: boolean; money: boolean; service: boolean };
  /** The sentences that described our services, joined: read to find the approved line they were reaching for. */
  serviceText: string;
}

// ---------------------------------------------------------------------------
// What our services do: never in the model's own words (owner's rule, 30 November 2026)
// ---------------------------------------------------------------------------

/** Who the sentence is about: us, a plan, the service. */
const ABOUT_US = /\b(?:we|we'll|we'd|we've|we're|our|ours|in the answer|the (?:visibility|growth|transformation) plan|visibility|growth|transformation|the plan|the plans|the service|the full report|ansa)\b/i;
/** Words that say what a service does, includes or delivers. */
const SERVICE_WORD =
  /\b(?:tests?|tested|testing|retest\w*|rebuil[dt]\w*|buil[dt]\w*|redesign\w*|set(?:s|ting)? (?:\w+ ){0,2}up|publish\w*|fix(?:es|ed|ing)?|monitor\w*|manag\w+|handl\w+|host\w*|maintain\w*|writ(?:e|es|ing)|wrote|creat\w+|design\w*|connect\w*|integrat\w+|tak(?:e|es|ing) over|answers? (?:the |your |after[- ]hours )?(?:phones?|calls)|tak(?:e|es|ing) (?:messages|bookings)|books?|draft\w*|includ\w+|cover(?:s|ed|ing)?|comes? with|offer(?:s|ed|ing)?|provid\w+|deliver\w*|receptionist|answer pages?|listings?|fix files?|review requests?|reply drafts?|custom tools?|warranty|optimi[sz]\w+|seo|marketing|advertis\w+|ads|can do|what we do|specializ\w+|speciali[sz]e)\b/i;
/** "It includes...", "That covers...": a description carried over from the sentence before. */
const CARRIED = /^(?:it|that|this|they|these|both|each)\b[^.?!]*\b(?:includes?|covers?|comes? with|gives? you|adds?|handles?|answers?|books?|takes?)\b/i;
/** An offer to explain or to send is not a description: "I can go through what Growth includes." */
const OFFERS_TO_EXPLAIN = /\b(?:i can|i could|i'll|i will|let me|happy to|glad to)\b[^.?!]*\b(?:explain|go through|walk you through|tell you|describe|email|send|check|pass)\b/i;

/** Does this sentence say, as a statement, what our services do, include or can do? */
export function describesService(sentence: string): boolean {
  if (/\?\s*$/.test(sentence)) return false; // a question asks; it does not describe
  if (DISCLAIMS.test(sentence) || OFFERS_TO_EXPLAIN.test(sentence)) return false;
  return (ABOUT_US.test(sentence) && SERVICE_WORD.test(sentence)) || CARRIED.test(sentence);
}

/** Is the caller asking about us: what we do, sell, include or can do? */
export function asksAboutUs(heard: string): boolean {
  return /\b(?:do you|can you|could you|will you|would you|are you|have you|does (?:it|that|the plan|your)|is (?:it|that|there)|what (?:do|does|is|are|about|else)|how (?:do|does|much|long)|who (?:are|is)|your (?:service|services|plan|plans|company|team|work|receptionist|price|prices))\b/i.test(heard)
    && /\b(?:you|your|yours|it|plan|plans|service|services|in the answer|include[sd]?|offer|cost|price)\b/i.test(heard);
}

/**
 * The approved line a cut description was reaching for, by what the caller asked and what the model
 * wrote: who we are, what we do, what a plan includes, the bridge for a problem already on record.
 * When none fits, the owner's line for a question nothing answers.
 */
export function approvedLineFor(o: { heard: string; wrote: string; bridges: string[]; has: (key: string) => boolean }): string | null {
  const pick = (key: string) => (o.has(key) ? key : null);
  if (/\bwho (?:are you|is this|am i (?:speaking|talking) (?:to|with))\b/i.test(o.heard)) return pick("who_is_calling") ?? pick("no_answer");
  if (/\bwhat (?:is it (?:that )?|else |exactly )?(?:do|does) (?:you|your company|in the answer)(?: guys)? do\b|\bwhat (?:do|does) (?:you|in the answer) (?:guys )?(?:do|offer|sell)\b|\bwhat is in the answer\b/i.test(o.heard)) return pick("what_we_do") ?? pick("no_answer");
  const text = `${o.heard} ${o.wrote}`;
  for (const plan of ["transformation", "growth", "visibility"]) {
    if (new RegExp(`\\b${plan}\\b`, "i").test(text) && o.has(`includes_${plan}`)) return `includes_${plan}`;
  }
  if (/\bfull report\b/i.test(text) && o.has("includes_report")) return "includes_report";
  for (const key of o.bridges) if (o.has(key)) return key;
  return pick("no_answer");
}

/** What the program says when a caller asks about our services and no approved line answers it. The owner's words. */
export const NO_ANSWER_LINE = "I don't want to guess on that. I can have the founder call or email you with the answer.";

const sameWords = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * The model's own words, without any sentence that states a number or a
 * result. Those are said only as fixed lines; a model sentence that tries is
 * simply not spoken, and the rest of the line is.
 */
export function ownWords(text: string, approved: string[] = []): OwnWords {
  // A fixed line the model wrote out word for word is the approved wording: it stays.
  const asWritten = new Set(approved.flatMap((a) => a.split(/(?<=[.?!])\s+/)).map(sameWords).filter(Boolean));
  const kept: string[] = [];
  const dropped: string[] = [];
  const service: string[] = [];
  for (const sentence of text.split(/(?<=[.?!])\s+/).map((s) => s.trim()).filter(Boolean)) {
    if (asWritten.has(sameWords(sentence))) { kept.push(sentence); continue; }
    // a number or a result first: "we tested six questions and you were not recommended" is a result, not a service
    const figure = saysNumber(sentence) || saysResult(sentence);
    const describes = !figure && describesService(sentence);
    if (describes) service.push(sentence);
    (figure || describes ? dropped : kept).push(sentence);
  }
  const all = dropped.join(" ");
  return {
    kept: kept.join(" "),
    dropped,
    about: {
      result: RESULT_WORD.test(all) && !BOOKING_WORD.test(all) && !service.length,
      money: /\b(?:dollars?|price[ds]?|cost[s]?|fee[s]?|a month|monthly|setup|cad)\b|\$/i.test(all),
      service: service.length > 0,
    },
    serviceText: service.join(" "),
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
    // what a plan includes is what our service does: always a fixed line, number or no number
    fixed.push({ key: `includes_${k}`, when: `what ${t.inSentence} ${t.kind === "one_time" ? "include" : "includes"}`, say: spoken(includes) });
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

/**
 * Lines of ours with no key yet. Each gets one: how we work, how buying works and who we are all say
 * what our service does, so none of them is left for the model's own words.
 */
export function split(lines: string[], prefix: string): { fixed: FixedLine[]; plain: string[] } {
  return { fixed: lines.map((l, i) => ({ key: `${prefix}${i + 1}`, say: spoken(l) })), plain: [] };
}

/**
 * An answer the owner wrote for an email, in the first person ("I store only..."), as the assistant
 * says it for the company ("We store only..."). Nothing else in it is changed.
 */
export function forPhone(text: string): string {
  return text
    .replace(/\bI am\b/g, "we are").replace(/\bI'm\b/g, "we're").replace(/\bI was\b/g, "we were")
    .replace(/\bI've\b/g, "we've").replace(/\bI'll\b/g, "we'll").replace(/\bI'd\b/g, "we'd")
    .replace(/\bI\b/g, "we").replace(/\bmy\b/g, "our").replace(/\bMy\b/g, "Our").replace(/\bme\b/g, "us").replace(/\bmine\b/g, "ours").replace(/\bmyself\b/g, "ourselves")
    .replace(/(^|[.?!]["”]?\s+)we\b/g, (_m, before: string) => `${before}We`);
}

/** Answers that only make sense in an email are not said on a call; who is calling is the line below instead. */
const NOT_FOR_A_CALL = new Set(["who_are_you"]);

/**
 * Every approved answer, on every call, said as the owner wrote it (an answer written for email is
 * put in the company's voice by `forPhone`). The model asks for one by its key; it never rewords one.
 */
export function answerFixed(answers: { key?: string; channel?: string; question: string; answer: string }[]): { fixed: FixedLine[]; plain: { question: string; answer: string }[] } {
  const fixed: FixedLine[] = [];
  answers.forEach((a, i) => {
    if (a.key && NOT_FOR_A_CALL.has(a.key)) return;
    fixed.push({ key: `answer_${a.key ?? i + 1}`, when: `they say or ask: "${a.question}"`, say: spoken(a.channel === "phone" ? a.answer : forPhone(a.answer)) });
  });
  return { fixed, plain: [] };
}

/** The bridge for each problem a caller may have shown: said only by its key, and only once their own words pointed to it. */
export function bridgeFixed(bridges: { pain: string; line: string }[]): FixedLine[] {
  return bridges.map((b) => ({ key: `bridge_${b.pain}`, when: `the one sentence on what we do about ${b.pain.replace(/_/g, " ")}, only after their own answer showed that problem`, say: b.line }));
}

/** What we do, in one line, for "what else do you do?"; and the line for a question no approved line answers. */
export function serviceFixed(positioning: string, who: { voiceName: string; company: string }): FixedLine[] {
  return [
    { key: "what_we_do", when: 'they ask what we do, or "what else do you do?"', say: positioning },
    { key: "who_is_calling", when: 'they ask "who are you?" or "who is this?"', say: `I'm ${who.voiceName}, the AI assistant from In The Answer. ${who.company}` },
    { key: "no_answer", when: "they ask something about our services that no line here answers", say: NO_ANSWER_LINE },
  ];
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
