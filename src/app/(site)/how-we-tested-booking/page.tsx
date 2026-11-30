import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { OUTCOMES } from "@/lib/patientTest/journey";
import { outcomeMarkSvg } from "@/lib/patientTest/marks";
import { BOOKING_TODAY, LIMITS, NEVER, OUTCOME_WORDS, disclaimer, longDate } from "@/lib/patientTest/words";
import { OUTCOME_MEANING, PATIENT_TESTED } from "../patientTested";
import site from "../site.module.css";
import s from "../how-we-counted/counted.module.css";
import p from "../patient.module.css";

export const metadata: Metadata = {
  title: "How we tested booking",
  description: "How the AI Patient Test works: one AI browsing agent, one patient task, one run on each clinic's own website, and what the agent never does.",
};

/** The method behind "Can AI book you?". Not shown until there is a real count (patientTested.ts). */
export default function HowWeTestedBooking() {
  const t = PATIENT_TESTED;
  if (!t) notFound();
  return (
    <div className={site.container}>
      <article className={`${site.prose} ${s.page}`}>
        <span className={site.eyebrow}>How we tested booking</span>
        <h1>Can an AI browsing agent get to the booking step on a clinic&rsquo;s own website?</h1>
        <p className={s.lead}>
          This page explains the &ldquo;Can AI book you?&rdquo; counts on our home page: the task, what the agent may and may not do,
          and what each result means. It records what one agent did on one day, not how good a clinic is.
        </p>

        <dl className={s.facts}>
          <div><dt>Clinics</dt><dd>{t.tested} {t.task.vertical} clinics in {t.city}</dd></div>
          <div><dt>Task</dt><dd>&ldquo;{t.task.text}&rdquo;</dd></div>
          <div><dt>Agent</dt><dd>An AI browsing agent, starting on each clinic&rsquo;s own website</dd></div>
          <div><dt>Date</dt><dd>{longDate(t.ranOn)}</dd></div>
        </dl>

        <h2>What the agent does</h2>
        <p>
          It is given one task, written the way a patient would ask, and starts on the clinic&rsquo;s own website. It may follow the
          clinic&rsquo;s booking link to its booking provider&rsquo;s public page. It reads each page and chooses which link or button to press,
          as a patient would. Seeing the calendar is the finish line.
        </p>

        <h2>What it never does</h2>
        <ul>{NEVER.map((n) => <li key={n}>{n}</li>)}</ul>
        <p>{LIMITS}</p>

        <h2>The four results</h2>
        <ul className={p.rows}>
          {OUTCOMES.map((o) => (
            <li key={o}>
              <span className={p.rowTop}>
                <span dangerouslySetInnerHTML={{ __html: outcomeMarkSvg(o, 3, { height: 22, slots: 3 }) }} />
                <span className={p.word}>{OUTCOME_WORDS[o]}</span>
                <strong className={p.n}>{t.byOutcome[o]}</strong>
              </span>
              <span className={s.note}>{OUTCOME_MEANING[o]}</span>
            </li>
          ))}
        </ul>

        <h2>Is AI booking real yet?</h2>
        <p>{BOOKING_TODAY}</p>

        <h2>What the count does not tell you</h2>
        <p>{disclaimer(t.ranOn)} Websites change, and a different task or a different day can end differently.</p>

        <div className={site.actions}>
          <Link href="/#get-report" className={site.btnPrimary}>Get your free report</Link>
          <Link href="/how-we-counted" className={site.btnOutline}>How we count AI recommendations</Link>
        </div>
      </article>
    </div>
  );
}
