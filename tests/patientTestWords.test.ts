import { describe, expect, it } from "vitest";
import { OUTCOMES } from "@/lib/patientTest/journey";
import { BOOKING_TODAY, LIMITS, METHOD_LINE, NEVER, OUTCOME_WORDS, disclaimer, forbiddenIn, longDate } from "@/lib/patientTest/words";
import { SAMPLE_COUNTS, SAMPLE_NO_WAY, SAMPLE_REACHED } from "@/lib/patientTest/fixtures";
import { outcomeMarkSvg } from "@/lib/patientTest/marks";
import { scanLanguage } from "@/lib/pipeline/verify";

const fixtureText = [SAMPLE_REACHED, SAMPLE_NO_WAY].flatMap((j) => [
  j.task.text,
  ...j.steps.map((s) => s.caption),
  ...j.blockers.flatMap((b) => [b.text, b.evidence]),
  ...Object.values(j.facts).map((f) => f!.value),
]);

describe("AI Patient Test wording", () => {
  it("dates the disclaimer the owner's way", () => {
    expect(longDate("2026-11-29")).toBe("29 November 2026");
    expect(disclaimer("2026-11-29")).toBe("One AI browsing agent, one task, one run on 29 November 2026. Not a prediction of what any assistant will do.");
  });

  it("has a word for every outcome", () => {
    for (const o of OUTCOMES) expect(OUTCOME_WORDS[o]).toMatch(/\w/);
  });

  it("never names an AI product or company in the fixed wording or the samples", () => {
    const all = [METHOD_LINE, BOOKING_TODAY, LIMITS, ...NEVER, ...Object.values(OUTCOME_WORDS), ...fixtureText];
    for (const t of all) expect(forbiddenIn(t), t).toEqual([]);
  });

  it("passes the language gate", () => {
    const all = [METHOD_LINE, BOOKING_TODAY, LIMITS, ...NEVER, ...fixtureText];
    for (const t of all) expect(scanLanguage(t, "patient test")).toEqual([]);
  });

  it("finds AI names and clinic names as whole words only", () => {
    expect(forbiddenIn("Tested with ChatGPT")).toEqual(["ChatGPT"]);
    expect(forbiddenIn("claude ran it")).toEqual(["Claude"]);
    expect(forbiddenIn("A gptx tool")).toEqual([]);
    expect(forbiddenIn("Sent by In The Answer Copilot")).toEqual([]);
    expect(forbiddenIn("Tested with Microsoft Copilot")).toEqual(["Copilot"]);
    expect(forbiddenIn("Seven clinics in Barrie", SAMPLE_COUNTS.clinicNames)).toEqual([]);
    expect(forbiddenIn("At Sample Dental Studio the agent", SAMPLE_COUNTS.clinicNames)).toEqual(["Sample Dental Studio"]);
  });

  it("never claims patients' agents book at Ontario clinics today", () => {
    expect(BOOKING_TODAY).toMatch(/early/);
    expect(BOOKING_TODAY).not.toMatch(/Ontario/);
  });
});

describe("journey track", () => {
  it("draws one dot per step, at most fifteen", () => {
    expect(outcomeMarkSvg("booking_step", 5).match(/<circle/g)).toHaveLength(5);
    expect(outcomeMarkSvg("booking_step", 40).match(/<circle/g)).toHaveLength(15);
  });

  it("draws each outcome differently", () => {
    const caps = OUTCOMES.map((o) => outcomeMarkSvg(o, 4).replace(/<svg[^>]*>/, ""));
    expect(new Set(caps).size).toBe(4);
    expect(outcomeMarkSvg("phone_only", 4)).toMatch(/stroke-dasharray/);
  });

  it("is hidden from screen readers unless it carries its word", () => {
    expect(outcomeMarkSvg("no_way", 3)).toMatch(/aria-hidden="true"/);
    expect(outcomeMarkSvg("no_way", 3, { label: OUTCOME_WORDS.no_way })).toMatch(/aria-label="Found no way to book"/);
  });

  it("lines up tracks drawn with the same number of slots", () => {
    const w = (svg: string) => svg.match(/width="(\d+)"/)![1];
    expect(w(outcomeMarkSvg("booking_step", 3, { slots: 10 }))).toBe(w(outcomeMarkSvg("no_way", 9, { slots: 10 })));
  });
});
