import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Offers } from "../../(site)/Offers";
import { ResultMark } from "../../(site)/ResultMark";
import { siteSwitches } from "../../(site)/switches";
import site from "../../(site)/site.module.css";
import { Shell } from "../../buy/Shell";
import type { PatientJourney } from "@/lib/patientTest/journey";
import { CLIP_BLOCKERS } from "@/lib/patientTest/journey";
import { SAMPLE_NO_WAY, SAMPLE_REACHED, SAMPLE_REACHED_BEFORE } from "@/lib/patientTest/fixtures";
import { BeforeAfter } from "./BeforeAfter";
import { outcomeMarkSvg } from "@/lib/patientTest/marks";
import { LINE_QUESTION, OUTCOME_WORDS, VISIBILITY_QUESTION, disclaimer, longDate } from "@/lib/patientTest/words";
import { ClipPlayer, type PlayerStep } from "./ClipPlayer";
import c from "./clip.module.css";
import shot1 from "../_sample/1.jpg";
import shot2 from "../_sample/2.jpg";
import shot3 from "../_sample/3.jpg";
import shot4 from "../_sample/4.jpg";
import shot5 from "../_sample/5.jpg";
import shot6 from "../_sample/6.jpg";
import shot7 from "../_sample/7.jpg";
import shot8 from "../_sample/8.jpg";

/** Private, never indexed, nothing loaded from a third party. */
export const metadata: Metadata = { title: "Your clinic's AI booking test", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const CODE_RE = /^[a-z0-9-]{4,64}$/;

/** The invented sample runs and their drawn screenshots (scripts/sample-clip-shots.ts). */
const SAMPLES: Record<string, PatientJourney> = { [SAMPLE_REACHED.code]: SAMPLE_REACHED, [SAMPLE_NO_WAY.code]: SAMPLE_NO_WAY };
const SAMPLE_SHOTS: Record<string, string> = Object.fromEntries(
  [shot1, shot2, shot3, shot4, shot5, shot6, shot7, shot8].map((s, i) => [`/c/sample/shot/${i + 1}`, s.src]),
);

/**
 * The journey behind a code. The samples are served from fixtures; a real clip will come only from
 * loadClip(code) in src/lib/patientTest/clip.ts (the build session's), which checks access and logs
 * the view. Until that exists, every other code is not found.
 */
async function clipFor(code: string): Promise<{ journey: PatientJourney; previous?: PatientJourney; contactHtml: string } | null> {
  const sample = SAMPLES[code];
  if (sample) return { journey: sample, previous: code === SAMPLE_REACHED.code ? SAMPLE_REACHED_BEFORE : undefined, contactHtml: "" };
  return null;
}

const address = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

function detail(j: PatientJourney): string {
  const n = j.steps.length;
  const secs = Math.max(1, Math.round((j.steps[n - 1]?.atMs ?? 0) / 1000));
  return `after ${n} ${n === 1 ? "step" : "steps"} and ${secs} seconds`;
}

const FACTS: { key: keyof PatientJourney["facts"]; label: string }[] = [
  { key: "hours", label: "Hours" },
  { key: "newPatients", label: "New patients" },
  { key: "insurance", label: "Insurance" },
  { key: "emergency", label: "Emergency care" },
];

export default async function ClipPage(props: PageProps<"/c/[code]">) {
  const code = (await props.params).code.toLowerCase();
  if (!CODE_RE.test(code)) notFound();
  const clip = await clipFor(code);
  if (!clip) notFound();
  const j = clip.journey;
  const switches = await siteSwitches();
  const word = OUTCOME_WORDS[j.outcome];
  const date = longDate(j.ranOn);
  const line = disclaimer(j.ranOn);

  const steps: PlayerStep[] = j.steps.map((s) => ({
    n: s.n,
    caption: s.caption,
    address: address(s.url),
    src: j.sample ? (SAMPLE_SHOTS[s.screenshot] ?? s.screenshot) : s.screenshot,
    focus: s.focus,
  }));

  return (
    <Shell
      after={<Offers switches={switches} eyebrow="What next?" />}
    >
      <div className={c.head}>
        <span className={site.eyebrow}>{LINE_QUESTION} · {j.city} · {date}</span>
        <h1>What happened when an AI browsing agent tried to book at {j.clinicName}</h1>
        <p className={c.headLead}>It was given one patient task and started on {j.clinicDomain}. It never fills in a form, never picks a time and never phones you: seeing the calendar is where it stops.</p>
        {j.sample && <p className={c.sampleNote}>This is a sample. The clinic and its website are invented, to show what a clip looks like.</p>}
      </div>

      <ClipPlayer
        question={LINE_QUESTION}
        task={j.task.text}
        city={j.city}
        date={date}
        clinicDomain={j.clinicDomain}
        steps={steps}
        outcomeWord={word}
        trackSvg={outcomeMarkSvg(j.outcome, j.steps.length, { height: 44, variant: "dark" })}
        outcomeDetail={detail(j)}
        blockers={j.blockers.slice(0, CLIP_BLOCKERS)}
        disclaimer={line}
        sample={!!j.sample}
      />

      <section className={c.section} aria-labelledby="result-h">
        <h2 id="result-h" className={c.h2}>Where your clinic stands</h2>
        <div className={c.pair}>
          <div className={c.result}>
            <span className={c.resultQ}>{LINE_QUESTION}</span>
            <span className={c.resultLine}>
              <span dangerouslySetInnerHTML={{ __html: outcomeMarkSvg(j.outcome, j.steps.length, { height: 28 }) }} />
              <span className={c.resultWord}>{word}</span>
            </span>
            <p className={c.resultSub}>One run on {date}, {detail(j)}.</p>
          </div>
          {j.visibility && (
            <div className={c.result}>
              <span className={c.resultQ}>{VISIBILITY_QUESTION}</span>
              <span className={c.resultLine}>
                <ResultMark status={j.visibility.recommended > 0 ? "recommended" : "not_named"} width={34} />
                <span className={c.resultWord}>{j.visibility.recommended > 0 ? "Recommended" : "Not recommended"}</span>
              </span>
              <p className={c.resultSub}>
                In {j.visibility.recommended} of {j.visibility.asked} answers, tested on {longDate(j.visibility.testedOn)}.
              </p>
            </div>
          )}
        </div>
      </section>

      {clip.previous && <BeforeAfter before={clip.previous} after={j} />}

      {j.blockers.length > 0 && (
        <section className={c.section} aria-labelledby="blockers-h">
          <h2 id="blockers-h" className={c.h2}>What stood in the way</h2>
          <ul className={c.rows}>
            {j.blockers.map((b) => (
              <li key={b.stepN + b.text}>
                <span className={c.rowLabel}>Step {b.stepN}</span>
                <span className={c.rowValue}><strong>{b.text}</strong><span className={c.rowSub}>{b.evidence}</span></span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={c.section} aria-labelledby="facts-h">
        <h2 id="facts-h" className={c.h2}>What the agent could find on your site</h2>
        <ul className={c.rows}>
          {FACTS.map(({ key, label }) => {
            const f = j.facts[key];
            return (
              <li key={key}>
                <span className={c.rowLabel}>{label}</span>
                <span className={c.rowValue}>
                  {f ? <><span>{f.value}</span><span className={c.rowSub}>Found at step {f.stepN}</span></> : <span className={c.rowSub}>Not found on the pages it visited</span>}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <section className={c.section} aria-labelledby="steps-h">
        <h2 id="steps-h" className={c.h2}>The run, step by step</h2>
        <ol className={c.rows}>
          {steps.map((s) => (
            <li key={s.n}>
              <span className={c.rowLabel}>Step {s.n}</span>
              <span className={c.rowValue}><span>{s.caption}</span><span className={c.addr}>{s.address}</span></span>
            </li>
          ))}
          <li>
            <span className={c.rowLabel}>Outcome</span>
            <span className={c.rowValue}><strong>{word}</strong></span>
          </li>
        </ol>
        <p className={c.note}>{line}</p>
      </section>

      <div className={c.contactSlot} dangerouslySetInnerHTML={{ __html: clip.contactHtml }} />

      <p className={c.note}>
        If we work on your booking path, we give the agent the same task again and show you the before and after. We cannot promise what any assistant will do.
      </p>
    </Shell>
  );
}
