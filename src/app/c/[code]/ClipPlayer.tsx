"use client";

import Image from "next/image";
import { useEffect, useMemo, useReducer, useRef } from "react";
import site from "../../(site)/site.module.css";
import c from "./clip.module.css";

export interface PlayerStep {
  n: number;
  caption: string;
  /** "sample-dental.example/contact": what the drawn address bar shows. */
  address: string;
  src: string;
  focus?: { x: number; y: number; w: number; h: number };
}

export interface PlayerProps {
  question: string;
  task: string;
  city: string;
  date: string;
  clinicDomain: string;
  steps: PlayerStep[];
  outcomeWord: string;
  /** The journey track as SVG, drawn for the ink stage. */
  trackSvg: string;
  /** "after 5 steps and 32 seconds" */
  outcomeDetail: string;
  blockers: { text: string; evidence: string; stepN: number }[];
  disclaimer: string;
  sample: boolean;
}

type Scene =
  | { kind: "intro"; ms: number }
  | { kind: "step"; ms: number; step: PlayerStep }
  | { kind: "outcome"; ms: number }
  | { kind: "blockers"; ms: number }
  | { kind: "end"; ms: number };

/** The clip runs 30 to 45 seconds: fixed scenes, and each step gets an equal share of what is left (2.5 to 5 s). */
const TARGET_MS = 40000;

function scenesFor(p: PlayerProps): Scene[] {
  const fixed = 4000 + 5000 + (p.blockers.length ? 6500 : 0) + 3500;
  const per = Math.max(2500, Math.min(5000, (TARGET_MS - fixed) / Math.max(1, p.steps.length)));
  return [
    { kind: "intro", ms: 4000 },
    ...p.steps.map((step) => ({ kind: "step" as const, ms: per, step })),
    { kind: "outcome", ms: 5000 },
    ...(p.blockers.length ? [{ kind: "blockers" as const, ms: 6500 }] : []),
    { kind: "end", ms: 3500 },
  ];
}

type PlayState = { i: number; elapsed: number; playing: boolean };
type Action = { type: "tick"; dt: number } | { type: "go"; to: number } | { type: "toggle" };

/** The clock: a tick moves time on and, at the end of a scene, moves to the next one or stops at the last. */
function step(s: PlayState, a: Action, scenes: Scene[]): PlayState {
  const lastI = scenes.length - 1;
  if (a.type === "go") return { ...s, i: Math.max(0, Math.min(lastI, a.to)), elapsed: 0 };
  if (a.type === "toggle") {
    const ended = !s.playing && s.i === lastI && s.elapsed >= scenes[lastI].ms;
    return ended ? { i: 0, elapsed: 0, playing: true } : { ...s, playing: !s.playing };
  }
  if (!s.playing) return s;
  const elapsed = s.elapsed + a.dt;
  if (elapsed < scenes[s.i].ms) return { ...s, elapsed };
  if (s.i < lastI) return { ...s, i: s.i + 1, elapsed: 0 };
  return { ...s, elapsed: scenes[lastI].ms, playing: false };
}

/**
 * The private clip: the agent's run on the clinic's own website, played scene by scene from
 * the screenshots the runner stored. Nothing plays until the viewer presses Play. Every scene
 * is also printed in words under the player (see the page), so the clip never depends on motion.
 */
export function ClipPlayer(p: PlayerProps) {
  const scenes = useMemo(() => scenesFor(p), [p]);
  const [{ i, elapsed, playing }, dispatch] = useReducer(
    (s: PlayState, a: Action): PlayState => step(s, a, scenes),
    { i: 0, elapsed: 0, playing: false },
  );
  const last = useRef<number | null>(null);

  useEffect(() => {
    if (!playing) return;
    last.current = null;
    let raf = 0;
    const tick = (t: number) => {
      const dt = last.current === null ? 0 : t - last.current;
      last.current = t;
      dispatch({ type: "tick", dt });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const go = (to: number) => dispatch({ type: "go", to });
  const ended = !playing && i === scenes.length - 1 && elapsed >= scenes[i].ms;
  const toggle = () => dispatch({ type: "toggle" });
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight") { e.preventDefault(); go(i + 1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); go(i - 1); }
    else if (e.key === " " && e.target === e.currentTarget) { e.preventDefault(); toggle(); }
  };

  const scene = scenes[i];
  const stepCount = p.steps.length;
  const label =
    scene.kind === "intro" ? "The task"
    : scene.kind === "step" ? `Step ${scene.step.n} of ${stepCount}`
    : scene.kind === "outcome" ? "The outcome"
    : scene.kind === "blockers" ? "What stood in the way"
    : "About this test";
  const caption =
    scene.kind === "intro" ? `An AI browsing agent was given this task and started on ${p.clinicDomain}.`
    : scene.kind === "step" ? scene.step.caption
    : scene.kind === "outcome" ? `${p.outcomeWord}, ${p.outcomeDetail}.`
    : scene.kind === "blockers" ? `${p.blockers.length === 1 ? "One thing" : `${p.blockers.length} things`} stood in the agent's way.`
    : p.disclaimer;

  return (
    <section className={c.player} aria-label="The recorded run" onKeyDown={onKey} tabIndex={0}>
      <div className={`${c.stage} ${scene.kind === "step" ? c.stageShot : scene.kind === "blockers" ? c.stageLight : c.stageInk}`}>
        {p.sample && <span className={c.sampleTag}>Sample: invented clinic</span>}

        {scene.kind === "intro" && (
          <div className={c.scene}>
            <span className={c.inkEyebrow}>{p.question}</span>
            <p className={c.where}>{p.city} · {p.date}</p>
            <p className={c.task}>“{p.task}”</p>
          </div>
        )}

        {scene.kind === "step" && (
          <div className={c.browser}>
            <div className={c.address}><span>{scene.step.address}</span></div>
            <div className={c.shot}>
              <Image src={scene.step.src} alt={`Screenshot at step ${scene.step.n}: ${scene.step.caption}`} fill unoptimized sizes="(max-width: 900px) 100vw, 860px" className={c.shotImg} />
              {scene.step.focus && (
                <span
                  className={c.focus}
                  aria-hidden="true"
                  style={{ left: `${scene.step.focus.x * 100}%`, top: `${scene.step.focus.y * 100}%`, width: `${scene.step.focus.w * 100}%`, height: `${scene.step.focus.h * 100}%` }}
                />
              )}
            </div>
          </div>
        )}

        {scene.kind === "outcome" && (
          <div className={c.scene}>
            <span className={c.inkEyebrow}>Outcome</span>
            <span className={c.bigTrack} dangerouslySetInnerHTML={{ __html: p.trackSvg }} />
            <p className={c.outcomeWord}>{p.outcomeWord}</p>
            <p className={c.where}>{p.outcomeDetail}</p>
          </div>
        )}

        {scene.kind === "blockers" && (
          <div className={c.scene}>
            <span className={site.eyebrow}>What stood in the way</span>
            <ol className={c.blockers}>
              {p.blockers.map((b) => (
                <li key={b.stepN + b.text}><strong>{b.text}</strong><span>Step {b.stepN}: {b.evidence}</span></li>
              ))}
            </ol>
          </div>
        )}

        {scene.kind === "end" && (
          <div className={c.scene}>
            <span className={c.inkEyebrow}>About this test</span>
            <p className={c.endLine}>{p.disclaimer}</p>
          </div>
        )}
      </div>

      <div className={c.under}>
        <div className={c.progress} aria-hidden="true">
          {scenes.map((s, n) => (
            <span key={n} className={c.seg}>
              <span className={c.segFill} style={{ width: `${n < i ? 100 : n > i ? 0 : Math.min(100, (elapsed / s.ms) * 100)}%` }} />
            </span>
          ))}
        </div>
        <div className={c.captionRow}>
          <p className={c.caption} aria-live={playing ? "off" : "polite"}>
            <span className={c.sceneLabel}>{label}</span>
            {caption}
          </p>
          <div className={c.controls}>
            <button type="button" className={c.ctl} onClick={() => go(i - 1)} disabled={i === 0} aria-label="Previous scene">‹</button>
            <button type="button" className={`${c.ctl} ${c.play}`} onClick={toggle} aria-label={playing ? "Pause" : ended ? "Play again" : "Play"}>
              {playing ? "Pause" : ended ? "Play again" : "Play"}
            </button>
            <button type="button" className={c.ctl} onClick={() => go(i + 1)} disabled={i === scenes.length - 1} aria-label="Next scene">›</button>
          </div>
        </div>
      </div>
    </section>
  );
}
