/**
 * Every sentence a city episode of the AI Patient Test shows or posts, and the
 * guard that refuses an episode before it is drawn. The renderer is
 * scripts/episode.ts; it draws only what episodeText() returns, so the guard
 * sees exactly what a viewer would.
 */
import { OUTCOMES, type EpisodeCounts, type Vertical } from "./journey";
import { LINE_NAME, LINE_QUESTION, OUTCOME_WORDS, disclaimer, forbiddenIn, longDate } from "./words";

export const CTA_LINE = "Your clinic's clip is ready:";
export const CTA_URL = "intheanswer.ca/clip";

const VERTICAL_WORD: Record<Vertical, string> = { dental: "dental", family: "family", medspa: "medspa" };

export function episodeText(e: EpisodeCounts) {
  const kind = VERTICAL_WORD[e.task.vertical];
  return {
    eyebrow: LINE_NAME,
    question: LINE_QUESTION,
    where: `${e.city} · ${kind} clinics · ${longDate(e.ranOn)}`,
    date: longDate(e.ranOn),
    taskLabel: "The task",
    task: e.task.text,
    taskNote: "An AI browsing agent tried it on each clinic's own website.",
    stopNote: "Seeing the calendar is the finish line. It never picks a time.",
    countsTitle: `${e.tested} ${kind} clinics in ${e.city}`,
    rows: OUTCOMES.map((o) => ({ o, word: OUTCOME_WORDS[o], n: e.byOutcome[o] })),
    cta: CTA_LINE,
    url: CTA_URL,
    disclaimer: disclaimer(e.ranOn),
  };
}

/** The post text that goes with the video. */
export function captionText(e: EpisodeCounts): string {
  const t = episodeText(e);
  const counts = t.rows.map((r) => `${r.n} ${r.word.charAt(0).toLowerCase()}${r.word.slice(1)}`).join(", ");
  return [
    `${LINE_QUESTION} We gave an AI browsing agent one patient task: "${t.task}"`,
    `It tried it on the websites of ${t.countsTitle} on ${t.date}: ${counts}.`,
    `${CTA_LINE} ${CTA_URL}`,
    t.disclaimer,
  ].join("\n\n");
}

/** Why an episode must not be rendered; empty when it may. */
export function episodeProblems(e: EpisodeCounts): string[] {
  const problems: string[] = [];
  const t = episodeText(e);
  const all = [t.eyebrow, t.question, t.where, t.taskLabel, t.task, t.taskNote, t.stopNote, t.countsTitle, ...t.rows.map((r) => r.word), t.cta, t.url, t.disclaimer, captionText(e)];
  for (const n of new Set(all.flatMap((s) => forbiddenIn(s, e.clinicNames)))) problems.push(`the text contains "${n}"`);
  if (!(e.tested > 0)) problems.push("no clinics tested");
  if (OUTCOMES.some((o) => !Number.isInteger(e.byOutcome[o]) || e.byOutcome[o] < 0)) problems.push("an outcome count is not a whole number");
  const sum = OUTCOMES.reduce((a, o) => a + (e.byOutcome[o] ?? 0), 0);
  if (sum !== e.tested) problems.push(`the outcome counts add up to ${sum}, not ${e.tested}`);
  return problems;
}
