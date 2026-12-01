import { describe, expect, it } from "vitest";
import { OUTCOMES, episodeCountsFrom, type PatientJourney } from "@/lib/patientTest/journey";
import {
  BOOKING_TODAY, BOT_CHECK_MEANS, INCOMPLETE_MEANS, INCOMPLETE_NOTE, LIMITS, LOGIN_MEANS, METHOD_LINE, NEVER, NO_WAY_MEANS, OUTCOME_WORDS,
  disclaimer, forbiddenIn, incompleteLine, longDate, notTestedLine, outcomeText,
} from "@/lib/patientTest/words";
import { SAMPLE_COUNTS, SAMPLE_INCOMPLETE, SAMPLE_NO_WAY, SAMPLE_PHONE, SAMPLE_REACHED, SAMPLE_REACHED_BEFORE } from "@/lib/patientTest/fixtures";
import { outcomeMarkSvg } from "@/lib/patientTest/marks";
import { BLOCKER_TEXT, INCONCLUSIVE_REASON, OUTCOME_PHRASE, OUTCOMES as RUNNER_OUTCOMES } from "@/lib/patientTest/types";
import { scanLanguage } from "@/lib/pipeline/verify";

const SAMPLES: PatientJourney[] = [SAMPLE_REACHED, SAMPLE_REACHED_BEFORE, SAMPLE_PHONE, SAMPLE_NO_WAY];
const fixtureText = SAMPLES.flatMap((j) => [
  j.task.text,
  ...j.steps.map((s) => s.caption),
  ...j.blockers.flatMap((b) => [b.text, b.evidence]),
  ...Object.values(j.facts).map((f) => f!.value),
  ...(j.outcomeNote ? [j.outcomeNote] : []),
]);
const methodText = [METHOD_LINE, BOOKING_TODAY, LIMITS, LOGIN_MEANS, BOT_CHECK_MEANS, NO_WAY_MEANS, INCOMPLETE_MEANS, INCOMPLETE_NOTE, ...NEVER];

describe("AI Patient Test wording", () => {
  it("dates the disclaimer the owner's way", () => {
    expect(longDate("2026-11-29")).toBe("29 November 2026");
    expect(disclaimer("2026-11-29")).toBe("One AI browsing agent, one task, one run on 29 November 2026. Not a prediction of what any assistant will do.");
  });

  // Owner's list of 30 November 2026. One list for the runner and the pictures: the same object, not a copy.
  it("has the owner's five outcomes, in order, from the runner's own list", () => {
    expect(OUTCOMES).toBe(RUNNER_OUTCOMES);
    expect(OUTCOME_WORDS).toBe(OUTCOME_PHRASE);
    expect(OUTCOMES.map((o) => OUTCOME_WORDS[o])).toEqual([
      "Reached the booking step", "Reached a request form", "Booking needs a login", "Phone or contact form only", "Found no way to book",
    ]);
    expect(Object.values(OUTCOME_WORDS).join(" ")).not.toMatch(/Phone only/);
  });

  it("says within how many pages when no way to book was found, and only then", () => {
    expect(outcomeText("no_way", 6)).toBe("Found no way to book within 6 pages");
    expect(outcomeText("no_way", 1)).toBe("Found no way to book within 1 page");
    expect(outcomeText("needs_login", 6)).toBe("Booking needs a login");
    expect(outcomeText("phone_or_contact", 3)).toBe("Phone or contact form only");
  });

  it("writes the one line for a run that could not be completed in the owner's words", () => {
    expect(incompleteLine("2026-11-29", INCONCLUSIVE_REASON.bot_check)).toBe("We could not complete the booking test on 29 November 2026: stopped by a bot check.");
    expect(incompleteLine("2026-11-29", "ran out of time.")).toBe("We could not complete the booking test on 29 November 2026: ran out of time.");
    expect(incompleteLine(SAMPLE_INCOMPLETE.ranOn, SAMPLE_INCOMPLETE.reason)).toMatch(/^We could not complete the booking test on 29 November 2026: /);
  });

  it("says how many clinics could not be tested, beside the count and never in it", () => {
    expect(notTestedLine(3)).toBe("3 more clinics could not be tested.");
    expect(notTestedLine(1)).toBe("1 more clinic could not be tested.");
    expect(notTestedLine(0)).toBe("");
  });

  it("never names an AI product or company in the fixed wording or the samples", () => {
    const all = [...methodText, ...Object.values(OUTCOME_WORDS), ...fixtureText, incompleteLine("2026-11-29", SAMPLE_INCOMPLETE.reason), notTestedLine(3)];
    for (const t of all) expect(forbiddenIn(t), t).toEqual([]);
  });

  it("passes the language gate", () => {
    for (const t of [...methodText, ...fixtureText]) expect(scanLanguage(t, "patient test"), t).toEqual([]);
  });

  it("says nothing about lost patients or revenue, and promises nothing about any assistant", () => {
    for (const t of [...methodText, ...fixtureText]) {
      expect(t, t).not.toMatch(/revenue|los(e|t|ing) patients|patients? (you )?(lose|lost|miss)/i);
      expect(t, t).not.toMatch(/will (be able to )?book you|guarantee/i);
    }
  });

  it("explains a login, a bot check and when no way to book may be said", () => {
    expect(LOGIN_MEANS).toContain("Booking needs a login");
    expect(BOT_CHECK_MEANS).toMatch(/could not be completed, and no result is given/);
    expect(BOT_CHECK_MEANS).toMatch(/stops at once and does not try again in that run/);
    expect(NO_WAY_MEANS).toMatch(/only after the home page, the menu, the footer, the contact page and every link that mentions booking/);
    expect(INCOMPLETE_MEANS).toMatch(/is not a result/);
    expect(INCOMPLETE_MEANS).toMatch(/once more after 7 days/);
    expect(LIMITS).toBe("At most 15 pages and 90 seconds per clinic, and one run per clinic every 30 days.");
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

describe("the samples are written the way a real run is stored", () => {
  it("uses the runner's fixed blocker kinds and their fixed sentences", () => {
    for (const j of SAMPLES) {
      for (const b of j.blockers) {
        expect(BLOCKER_TEXT[b.kind], `${j.code}: ${b.kind}`).toBeDefined();
        expect(b.text).toBe(BLOCKER_TEXT[b.kind]);
        expect(b.stepN).toBeGreaterThanOrEqual(1);
        expect(b.stepN).toBeLessThanOrEqual(j.steps.length);
      }
    }
  });

  it("uses the program's own captions, and says who chose each step", () => {
    for (const j of SAMPLES) {
      expect(j.steps[0]).toMatchObject({ caption: "Opened the clinic's website.", chosenBy: "program" });
      for (const s of j.steps.slice(1)) {
        expect(s.caption, s.caption).toMatch(/^(Followed the link "[^"]+"\.|Followed "[^"]+" to the booking page on [a-z0-9.-]+\.|Pressed "[^"]+"\.)$/);
        expect(["agent", "program"]).toContain(s.chosenBy);
      }
      expect(j.pages).toBe(j.steps.length);
    }
  });

  it("has a sample for the outcomes a clinic most needs to see, and one run that could not be completed", () => {
    expect(SAMPLE_REACHED.outcome).toBe("booking_step");
    expect(SAMPLE_REACHED_BEFORE.outcome).toBe("phone_or_contact");
    expect(SAMPLE_PHONE.outcome).toBe("phone_or_contact");
    expect(SAMPLE_NO_WAY.outcome).toBe("no_way");
    expect(outcomeText(SAMPLE_NO_WAY.outcome, SAMPLE_NO_WAY.pages)).toBe("Found no way to book within 3 pages");
    // the page a phone number is on is not a "no way to book" page
    expect(SAMPLE_PHONE.blockers[0].evidence).toMatch(/\(555\) 010-0199/);
    expect(SAMPLE_NO_WAY.blockers.map((b) => b.kind)).toEqual(["no_booking_control"]);
    expect(SAMPLE_INCOMPLETE).toMatchObject({ reason: "stopped by a bot check", sample: true });
    expect("outcome" in SAMPLE_INCOMPLETE).toBe(false);
    for (const s of [...SAMPLES, SAMPLE_INCOMPLETE]) expect(s.sample, s.code).toBe(true);
  });

  it("counts add up: tested is the five outcomes, and not tested stands beside it", () => {
    const sum = OUTCOMES.reduce((a, o) => a + SAMPLE_COUNTS.byOutcome[o], 0);
    expect(sum).toBe(SAMPLE_COUNTS.tested);
    expect(SAMPLE_COUNTS.notTested).toBe(3);
    expect(Object.keys(SAMPLE_COUNTS.byOutcome).sort()).toEqual([...OUTCOMES].sort());
  });

  it("takes the runner's counts under the names the pictures read", () => {
    const run = { tested: 5, booking_step: 1, request_form: 1, needs_login: 1, phone_or_contact: 1, no_way: 1, not_tested: 2 };
    const e = episodeCountsFrom(run, { task: SAMPLE_COUNTS.task, city: "Barrie", ranOn: "2026-12-02", clinicNames: [] });
    expect(e).toMatchObject({ tested: 5, notTested: 2, byOutcome: { booking_step: 1, request_form: 1, needs_login: 1, phone_or_contact: 1, no_way: 1 } });
  });
});

describe("journey track", () => {
  it("draws one dot per step, at most fifteen", () => {
    expect(outcomeMarkSvg("booking_step", 5).match(/<circle/g)).toHaveLength(5);
    expect(outcomeMarkSvg("booking_step", 40).match(/<circle/g)).toHaveLength(15);
  });

  it("draws each of the five outcomes differently, by shape and not by colour alone", () => {
    const caps = OUTCOMES.map((o) => outcomeMarkSvg(o, 4).replace(/<svg[^>]*>/, ""));
    expect(new Set(caps).size).toBe(5);
    expect(outcomeMarkSvg("phone_or_contact", 4)).toMatch(/stroke-dasharray/);
    // a login is a closed padlock: a shackle (a path) on a solid body, and nothing dashed or cut short
    const login = outcomeMarkSvg("needs_login", 4);
    expect(login).toMatch(/<path d="M[^"]+ a6\.5 6\.5 0 0 1 13 0/);
    expect(login).not.toMatch(/stroke-dasharray/);
    // with every colour taken out, the five are still five different drawings
    const shapes = caps.map((c) => c.replace(/(fill|stroke)="#[0-9A-Fa-f]{3,8}"/g, ""));
    expect(new Set(shapes).size).toBe(5);
  });

  it("is hidden from screen readers unless it carries its word", () => {
    expect(outcomeMarkSvg("no_way", 3)).toMatch(/aria-hidden="true"/);
    expect(outcomeMarkSvg("no_way", 3, { label: OUTCOME_WORDS.no_way })).toMatch(/aria-label="Found no way to book"/);
    expect(outcomeMarkSvg("needs_login", 3, { label: OUTCOME_WORDS.needs_login })).toMatch(/aria-label="Booking needs a login"/);
  });

  it("lines up tracks drawn with the same number of slots", () => {
    const w = (svg: string) => svg.match(/width="(\d+)"/)![1];
    const widths = OUTCOMES.map((o, i) => w(outcomeMarkSvg(o, 3 + i, { slots: 10 })));
    expect(new Set(widths).size).toBe(1);
  });
});
