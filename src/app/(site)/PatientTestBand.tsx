import Link from "next/link";
import { OUTCOMES, type Vertical } from "@/lib/patientTest/journey";
import { outcomeMarkSvg } from "@/lib/patientTest/marks";
import { AVAILABILITY, LINE_QUESTION, METHOD_LINE, OUTCOME_WORDS, disclaimer, notTestedLine } from "@/lib/patientTest/words";
import { EXAMPLE_TASK, OUTCOME_MEANING, type PatientTested } from "./patientTested";
import site from "./site.module.css";
import p from "./patient.module.css";

const KIND: Record<Vertical, string> = { dental: "dental", family: "family", medspa: "medspa" };

const track = (o: (typeof OUTCOMES)[number]) => outcomeMarkSvg(o, 3, { height: 22, slots: 3 });

/**
 * "Can AI book you?" on the home page. With a real count: the latest city counts of the AI Patient
 * Test, each outcome drawn as its journey track with its word, and how many clinics could not be
 * tested. Before the first real run: what the test is and the five ways a run can end, without a
 * single figure.
 */
export function PatientTestBand({ tested }: { tested: PatientTested | null }) {
  return tested ? <Counted tested={tested} /> : <Teaser />;
}

/** What is not a result, and how to stay out: one small paragraph under either version of the band. */
function Asides() {
  return (
    <p className={p.fine}>
      A check for a human visitor that stops the agent before booking can be seen is not a result: that test could not be
      completed. To keep our crawler off your website, see <Link href="/bot" className={p.link}>our crawler page</Link>.
    </p>
  );
}

function Teaser() {
  return (
    <section className={`${site.band} ${site.bandRule}`} aria-labelledby="book-h">
      <div className={`${site.container} ${p.wrap}`}>
        <div className={p.main}>
          <span className={site.eyebrow}>New test · {LINE_QUESTION}</span>
          <h2 id="book-h" className={site.h2}>Can an AI browsing agent get to the booking step on your website?</h2>
          <p className={p.lead}>
            We give an AI browsing agent one task, written the way a patient would ask, and start it on your clinic&rsquo;s
            own website. It records every page it opens and how far it gets. It never fills in a form, never picks a time
            and never phones you: seeing the calendar is where it stops.
          </p>
          <div className={p.example}>
            <span className={p.exampleLabel}>A patient task, for example</span>
            <p className={site.bubbleSmall}>{EXAMPLE_TASK}</p>
          </div>
          <p className={p.avail}>{AVAILABILITY}</p>
        </div>
        <div className={p.side}>
          <span className={p.sideHead}>Five ways a run can end</span>
          <ul className={p.rows}>
            {OUTCOMES.map((o) => (
              <li key={o}>
                <span className={p.rowTop}>
                  <span dangerouslySetInnerHTML={{ __html: track(o) }} />
                  <span className={p.word}>{OUTCOME_WORDS[o]}</span>
                </span>
                <span className={p.meaning}>{OUTCOME_MEANING[o]}</span>
              </li>
            ))}
          </ul>
          <p className={p.fine}>
            {METHOD_LINE} <Link href="/how-we-tested-booking" className={p.link}>How we test</Link>
          </p>
          <Asides />
        </div>
      </div>
    </section>
  );
}

function Counted({ tested }: { tested: PatientTested }) {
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
          <p className={p.avail}>{AVAILABILITY}</p>
        </div>
        <div className={p.side}>
          <ul className={p.rows}>
            {OUTCOMES.map((o) => (
              <li key={o}>
                <span className={p.rowTop}>
                  <span dangerouslySetInnerHTML={{ __html: track(o) }} />
                  <span className={p.word}>{OUTCOME_WORDS[o]}</span>
                  <strong className={p.n}>{tested.byOutcome[o]}</strong>
                </span>
                <span className={p.track} aria-hidden="true"><span className={p.bar} style={{ width: `${(tested.byOutcome[o] / max) * 100}%` }} /></span>
              </li>
            ))}
          </ul>
          <p className={p.fine}>
            {tested.notTested > 0 ? `${notTestedLine(tested.notTested)} ` : ""}
            {disclaimer(tested.ranOn)} <Link href="/how-we-tested-booking" className={p.link}>How we tested</Link>
          </p>
          <Asides />
        </div>
      </div>
    </section>
  );
}
