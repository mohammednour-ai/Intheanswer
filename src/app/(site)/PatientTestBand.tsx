import Link from "next/link";
import { OUTCOMES, type Vertical } from "@/lib/patientTest/journey";
import { outcomeMarkSvg } from "@/lib/patientTest/marks";
import { LINE_QUESTION, OUTCOME_WORDS, disclaimer } from "@/lib/patientTest/words";
import type { PatientTested } from "./patientTested";
import site from "./site.module.css";
import p from "./patient.module.css";

const KIND: Record<Vertical, string> = { dental: "dental", family: "family", medspa: "medspa" };

/**
 * "Can AI book you?" on the home page: the latest city counts of the AI Patient Test, each outcome
 * drawn as its journey track with its word. Renders nothing until there is a real count.
 */
export function PatientTestBand({ tested }: { tested: PatientTested | null }) {
  if (!tested) return null;
  const max = Math.max(1, ...OUTCOMES.map((o) => tested.byOutcome[o]));
  return (
    <section className={`${site.band} ${site.bandRule}`} aria-labelledby="book-h">
      <div className={`${site.container} ${p.wrap}`}>
        <div className={p.main}>
          <span className={site.eyebrow}>{LINE_QUESTION}</span>
          <h2 id="book-h" className={p.title}>
            <span className={p.figure}>{tested.byOutcome.booking_step} <span className={p.of}>of {tested.tested}</span></span>
            <span className={site.h2}>
              {KIND[tested.task.vertical]} clinics in {tested.city}: an AI browsing agent reached the booking step.
            </span>
          </h2>
          <p className={site.bubbleSmall}>{tested.task.text}</p>
        </div>
        <div className={p.side}>
          <ul className={p.rows}>
            {OUTCOMES.map((o) => (
              <li key={o}>
                <span className={p.rowTop}>
                  <span dangerouslySetInnerHTML={{ __html: outcomeMarkSvg(o, 3, { height: 22, slots: 3 }) }} />
                  <span className={p.word}>{OUTCOME_WORDS[o]}</span>
                  <strong className={p.n}>{tested.byOutcome[o]}</strong>
                </span>
                <span className={p.track} aria-hidden="true"><span className={p.bar} style={{ width: `${(tested.byOutcome[o] / max) * 100}%` }} /></span>
              </li>
            ))}
          </ul>
          <p className={p.fine}>
            {disclaimer(tested.ranOn)} <Link href="/how-we-tested-booking" className={p.link}>How we tested</Link>
          </p>
        </div>
      </div>
    </section>
  );
}
