import type { PatientJourney } from "@/lib/patientTest/journey";
import { outcomeMarkSvg } from "@/lib/patientTest/marks";
import { longDate, outcomeText } from "@/lib/patientTest/words";
import c from "./clip.module.css";

/**
 * A re-test for a subscriber: the same task on the same clinic's website, before and after our
 * work, each as its journey track with its date and its result in words. It shows what happened;
 * it does not say why, and it promises nothing about any assistant.
 */
export function BeforeAfter({ before, after }: { before: PatientJourney; after: PatientJourney }) {
  const slots = Math.max(before.steps.length, after.steps.length);
  const runs = [
    { label: "Before", j: before },
    { label: "After", j: after },
  ];
  return (
    <section className={c.section} aria-labelledby="ba-h">
      <h2 id="ba-h" className={c.h2}>The same task, before and after</h2>
      <ul className={c.rows}>
        {runs.map(({ label, j }) => (
          <li key={label}>
            <span className={c.rowLabel}>{label} · {longDate(j.ranOn)}</span>
            <span className={c.rowValue}>
              <span className={c.resultLine}>
                <span dangerouslySetInnerHTML={{ __html: outcomeMarkSvg(j.outcome, j.steps.length, { height: 24, slots }) }} />
                <strong>{outcomeText(j.outcome, j.pages)}</strong>
              </span>
              <span className={c.rowSub}>{j.steps.length} {j.steps.length === 1 ? "step" : "steps"}{j.blockers[0] ? `. Stood in the way: ${j.blockers[0].text}` : ""}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className={c.note}>Two runs of one AI browsing agent with the same task. Not a prediction of what any assistant will do.</p>
    </section>
  );
}
