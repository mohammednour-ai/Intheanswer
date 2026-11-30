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

  it("refuses counts that do not add up", () => {
    const e = { ...real, tested: 33 };
    expect(episodeProblems(e).join(" ")).toMatch(/add up to 32, not 33/);
  });

  it("refuses a run with no clinics", () => {
    const e = { ...real, tested: 0, byOutcome: { booking_step: 0, request_form: 0, phone_only: 0, no_way: 0 } };
    expect(episodeProblems(e)).toContain("no clinics tested");
  });
});

describe("city episode wording", () => {
  it("ends on the owner's call to action and carries the dated disclaimer", () => {
    const t = episodeText(real);
    expect(`${t.cta} ${t.url}`).toBe("Your clinic's clip is ready: intheanswer.ca/clip");
    expect(t.disclaimer).toBe("One AI browsing agent, one task, one run on 29 November 2026. Not a prediction of what any assistant will do.");
  });

  it("states the counts as words in the caption", () => {
    const c = captionText(real);
    expect(c).toContain("32 dental clinics in Barrie on 29 November 2026");
    expect(c).toContain("7 reached the booking step, 9 reached a request form, 11 phone only, 5 found no way to book");
    expect(c).toContain(`${CTA_LINE} ${CTA_URL}`);
    expect(c).not.toMatch(/patients? (lost|missed)|revenue/i);
  });
});
