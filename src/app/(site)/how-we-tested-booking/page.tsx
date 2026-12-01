import type { Metadata } from "next";
import Link from "next/link";
import { OUTCOMES } from "@/lib/patientTest/journey";
import { outcomeMarkSvg } from "@/lib/patientTest/marks";
import {
  BOOKING_TODAY, BOT_CHECK_MEANS, INCOMPLETE_MEANS, LIMITS, LOGIN_MEANS, METHOD_LINE, NEVER, NO_WAY_MEANS, OUTCOME_WORDS, disclaimer, longDate, notTestedLine,
} from "@/lib/patientTest/words";
import { EXAMPLE_TASK, OUTCOME_MEANING, PATIENT_TESTED } from "../patientTested";
import site from "../site.module.css";
import s from "../how-we-counted/counted.module.css";
import p from "../patient.module.css";

export const metadata: Metadata = {
  title: "How we tested booking",
  description: "How the AI Patient Test works: one AI browsing agent, one patient task, one run on each clinic's own website, and what the agent never does.",
};

/**
 * The method behind "Can AI book you?". Before the first real run (patientTested.ts is null) it
 * describes the test with no figures, no city and no date; after it, it explains the counts.
 */
export default function HowWeTestedBooking() {
  const t = PATIENT_TESTED;
  return (
    <div className={site.container}>
      <article className={`${site.prose} ${s.page}`}>
        <span className={site.eyebrow}>{t ? "How we tested booking" : "How we test booking"}</span>
        <h1>Can an AI browsing agent get to the booking step on a clinic&rsquo;s own website?</h1>
        {t ? (
          <p className={s.lead}>
            This page explains the &ldquo;Can AI book you?&rdquo; counts on our home page: the task, what the agent may and may not do,
            and what each result means. It records what one agent did on one day, not how good a clinic is.
          </p>
        ) : (
          <p className={s.lead}>
            This page explains our new test, &ldquo;Can AI book you?&rdquo;: the task, what the agent may and may not do, and what each
            result means. It records what one agent does on one day, not how good a clinic is.
          </p>
        )}

        {t ? (
          <dl className={s.facts}>
            <div><dt>Clinics with a result</dt><dd>{t.tested} {t.task.vertical} clinics in {t.city}</dd></div>
            <div><dt>Could not be tested</dt><dd>{t.notTested} {t.notTested === 1 ? "clinic" : "clinics"}</dd></div>
            <div><dt>Task</dt><dd>&ldquo;{t.task.text}&rdquo;</dd></div>
            <div><dt>Agent</dt><dd>An AI browsing agent, starting on each clinic&rsquo;s own website</dd></div>
            <div><dt>Date</dt><dd>{longDate(t.ranOn)}</dd></div>
          </dl>
        ) : (
          <dl className={s.facts}>
            <div><dt>Task, for example</dt><dd>&ldquo;{EXAMPLE_TASK}&rdquo;</dd></div>
            <div><dt>Agent</dt><dd>An AI browsing agent, starting on each clinic&rsquo;s own website</dd></div>
            <div><dt>Runs</dt><dd>One run per clinic, at most once every 30 days</dd></div>
          </dl>
        )}

        <h2>What the agent does</h2>
        <p>
          It is given one task, written the way a patient would ask, and starts on the clinic&rsquo;s own website. It may follow the
          clinic&rsquo;s booking link to its booking provider&rsquo;s public page. It reads each page and chooses which link or button to press,
          as a patient would. Seeing the calendar is the finish line.
        </p>

        <h2>What it never does</h2>
        <ul>{NEVER.map((n) => <li key={n}>{n}</li>)}</ul>
        <p>{LIMITS}</p>

        <h2>The five results</h2>
        <ul className={p.rows}>
          {OUTCOMES.map((o) => (
            <li key={o}>
              <span className={p.rowTop}>
                <span dangerouslySetInnerHTML={{ __html: outcomeMarkSvg(o, 3, { height: 22, slots: 3 }) }} />
                <span className={p.word}>{OUTCOME_WORDS[o]}</span>
                {t && <strong className={p.n}>{t.byOutcome[o]}</strong>}
              </span>
              <span className={s.note}>{OUTCOME_MEANING[o]}</span>
            </li>
          ))}
        </ul>
        <p>When a page could be read two ways, the clinic gets the better of the two results.</p>
        {t && t.notTested > 0 && <p>{notTestedLine(t.notTested)} They are not in any of the five counts.</p>}

        <h2>A login, or a check for a human visitor</h2>
        <p>{LOGIN_MEANS}</p>
        <p>{BOT_CHECK_MEANS}</p>

        <h2>When we say &ldquo;Found no way to book&rdquo;</h2>
        <p>{NO_WAY_MEANS}</p>

        <h2>When a test could not be completed</h2>
        <p>{INCOMPLETE_MEANS}</p>

        <h2>Keeping our crawler out</h2>
        <p>
          A clinic can keep this test, and every other visit by our crawler, off its website. <Link href="/bot">Our crawler page</Link> says
          who we are, what the crawler does and never does, and the two ways to opt out.
        </p>

        <h2>Is AI booking real yet?</h2>
        <p>{BOOKING_TODAY}</p>

        <h2>{t ? "What the count does not tell you" : "What a result does not tell you"}</h2>
        <p>{t ? disclaimer(t.ranOn) : METHOD_LINE} Websites change, and a different task or a different day can end differently.</p>

        <div className={site.actions}>
          <Link href="/#get-report" className={site.btnPrimary}>Get your free report</Link>
          <Link href="/how-we-counted" className={site.btnOutline}>How we count AI recommendations</Link>
        </div>
      </article>
    </div>
  );
}
