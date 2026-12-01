import { describe, expect, it } from "vitest";
import { SAMPLE_COUNTS } from "@/lib/patientTest/fixtures";
import { CTA_LINE, CTA_URL, captionText, episodeProblems, episodeText } from "@/lib/patientTest/episodeText";
import type { EpisodeCounts } from "@/lib/patientTest/journey";

const real: EpisodeCounts = { ...SAMPLE_COUNTS, sample: false };

describe("city episode guard", () => {
  it("lets clean counts through", () => {
    expect(episodeProblems(real)).toEqual([]);
  });

  it("refuses a clinic name anywhere in the text", () => {
    const e = { ...real, city: "Sample Dental Studio" };
    expect(episodeProblems(e).join(" ")).toMatch(/Sample Dental Studio/);
  });

  it("refuses an AI product or company name", () => {
    const e = { ...real, task: { ...real.task, text: "Ask ChatGPT to find a dentist this Saturday." } };
    expect(episodeProblems(e).join(" ")).toMatch(/ChatGPT/);
  });

  it("refuses counts that do not add up: tested is the five outcomes and nothing else", () => {
    expect(episodeProblems({ ...real, tested: 33 }).join(" ")).toMatch(/add up to 32, not 33/);
    // the clinics that could not be tested are not part of "tested": adding them in is refused
    expect(episodeProblems({ ...real, tested: real.tested + real.notTested }).join(" ")).toMatch(/add up to 32, not 35/);
  });

  it("refuses a run with no clinics, and a not-tested count that is not a whole number", () => {
    const none = { ...real, tested: 0, byOutcome: { booking_step: 0, request_form: 0, needs_login: 0, phone_or_contact: 0, no_way: 0 } };
    expect(episodeProblems(none)).toContain("no clinics tested");
    expect(episodeProblems({ ...real, notTested: -1 }).join(" ")).toMatch(/could not be tested is not a whole number/);
    expect(episodeProblems({ ...real, notTested: 1.5 }).join(" ")).toMatch(/could not be tested is not a whole number/);
  });
});

describe("city episode wording", () => {
  it("ends on the owner's call to action and carries the dated disclaimer", () => {
    const t = episodeText(real);
    expect(`${t.cta} ${t.url}`).toBe("Your clinic's clip is ready: intheanswer.ca/clip");
    expect(t.disclaimer).toBe("One AI browsing agent, one task, one run on 29 November 2026. Not a prediction of what any assistant will do.");
  });

  it("shows the five outcomes in the owner's words, in order, and how many clinics could not be tested", () => {
    const t = episodeText(real);
    expect(t.rows.map((r) => [r.word, r.n])).toEqual([
      ["Reached the booking step", 7], ["Reached a request form", 9], ["Booking needs a login", 3], ["Phone or contact form only", 9], ["Found no way to book", 4],
    ]);
    expect(t.countsTitle).toBe("32 dental clinics in Barrie");
    expect(t.notTested).toBe("3 more clinics could not be tested.");
    expect(episodeText({ ...real, notTested: 0 }).notTested).toBe("");
  });

  it("states the counts in the caption, with the clinics that could not be tested beside them", () => {
    const c = captionText(real);
    expect(c).toContain("It got a result on the websites of 32 dental clinics in Barrie on 29 November 2026.");
    expect(c).toContain("Reached the booking step: 7. Reached a request form: 9. Booking needs a login: 3. Phone or contact form only: 9. Found no way to book: 4. 3 more clinics could not be tested.");
    expect(c).toContain(`${CTA_LINE} ${CTA_URL}`);
    expect(c).not.toMatch(/phone only\b/i);
    expect(c).not.toMatch(/patients? (lost|missed)|revenue/i);
    expect(captionText({ ...real, notTested: 0 })).not.toMatch(/could not be tested/);
  });
});
