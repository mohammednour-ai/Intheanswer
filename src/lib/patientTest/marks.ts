/**
 * The journey track: the mark of the AI Patient Test. One dot per step the
 * agent took, joined by a line, ending in a cap that shows the outcome in the
 * same language as the answer mark (src/app/(site)/ResultMark.tsx):
 *   filled blue    Reached the booking step
 *   outlined blue  Reached a request form
 *   a padlock      Booking needs a login (the way is there, and it is closed)
 *   dashed grey    Phone or contact form only
 *   cut short      Found no way to book (the line stops at a bar, no cap)
 * Colour never carries the meaning alone: every cap has its own shape, and the
 * word is printed beside it (OUTCOME_WORDS), or passed as `label` so it is the
 * mark's accessible name.
 *
 * An SVG string, like markSvg() in src/lib/brand.ts, so React pages, report
 * and teaser HTML and the episode videos all draw the same thing.
 */
import { BRAND } from "../brand";
import { MAX_STEPS, type Outcome } from "./journey";

const R = 6;
const GAP = 24;
const MID = 16;
const CAP_W = 52;
const CAP_H = 20;

export interface TrackOptions {
  /** Height in px; the width follows from the number of steps. Default 32. */
  height?: number;
  /** "dark" for ink backgrounds. */
  variant?: "light" | "dark";
  /** The accessible name (usually the outcome word). Without it the SVG is hidden from screen readers. */
  label?: string;
  /** Draw this many step slots, so tracks in a list line up; extra slots stay empty. */
  slots?: number;
}

/** Width in viewBox units of a track with this many step slots. */
function trackUnits(slots: number): number {
  return R + 2 + (slots - 1) * GAP + R + 14 + CAP_W + 4;
}

export function outcomeMarkSvg(outcome: Outcome, steps: number, opts: TrackOptions = {}): string {
  const n = Math.max(1, Math.min(MAX_STEPS, Math.round(steps)));
  const slots = Math.max(n, Math.min(MAX_STEPS, opts.slots ?? n));
  const dark = opts.variant === "dark";
  const grey = dark ? BRAND.darkGrey : BRAND.listGrey;
  const blue = dark ? BRAND.blueOnDark : BRAND.blue;
  const ink = dark ? "#FFFFFF" : BRAND.muted;
  const units = trackUnits(slots);
  const h = opts.height ?? 32;
  const w = Math.round((units * h) / 32);
  const x0 = R + 2;
  const lastX = x0 + (n - 1) * GAP;
  const capX = lastX + R + 14;
  // The padlock sits where a cap would, in the middle of its width.
  const lockW = 24;
  const lockX = capX + 2;

  const parts: string[] = [];
  // The line from the first dot to the cap (to the padlock, or to the stop bar when no way was found).
  const lineEnd = outcome === "no_way" ? lastX + R + 12 : outcome === "needs_login" ? lockX : capX;
  parts.push(`<line x1="${x0}" y1="${MID}" x2="${lineEnd}" y2="${MID}" stroke="${grey}" stroke-width="2"/>`);
  for (let i = 0; i < n; i++) parts.push(`<circle cx="${x0 + i * GAP}" cy="${MID}" r="${R}" fill="${grey}"/>`);

  const cy = MID - CAP_H / 2;
  if (outcome === "booking_step") {
    parts.push(`<rect x="${capX}" y="${cy}" width="${CAP_W}" height="${CAP_H}" rx="10" fill="${blue}"/>`);
  } else if (outcome === "request_form") {
    parts.push(`<rect x="${capX + 2}" y="${cy + 2}" width="${CAP_W - 4}" height="${CAP_H - 4}" rx="8" fill="none" stroke="${blue}" stroke-width="4"/>`);
  } else if (outcome === "needs_login") {
    // A closed padlock: a solid body with its shackle. Whole and shut, not broken and not empty.
    const bodyY = MID - 3;
    const cx = lockX + lockW / 2;
    parts.push(`<path d="M${cx - 6.5} ${bodyY} v-4.5 a6.5 6.5 0 0 1 13 0 v4.5" fill="none" stroke="${ink}" stroke-width="3.5" stroke-linecap="round"/>`);
    parts.push(`<rect x="${lockX}" y="${bodyY}" width="${lockW}" height="15" rx="3.5" fill="${ink}"/>`);
  } else if (outcome === "phone_or_contact") {
    parts.push(`<rect x="${capX + 2}" y="${cy + 2}" width="${CAP_W - 4}" height="${CAP_H - 4}" rx="8" fill="none" stroke="${ink}" stroke-width="3" stroke-dasharray="7 6"/>`);
  } else {
    parts.push(`<rect x="${lastX + R + 12}" y="${MID - 10}" width="4" height="20" rx="2" fill="${ink}"/>`);
  }

  const a11y = opts.label ? `role="img" aria-label="${opts.label.replace(/"/g, "&quot;")}"` : 'aria-hidden="true"';
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${units} 32" ${a11y}>${parts.join("")}</svg>`;
}
