/**
 * Renders one public city episode of the AI Patient Test ("Can AI book you?"):
 * a 24-second silent video in our own animated design, vertical (1080x1920) and
 * square (1080x1080), plus a poster image and the caption text.
 *
 *   npx tsx --env-file-if-exists=.env.local scripts/episode.ts <counts.json> <out-dir>
 *   npx tsx --env-file-if-exists=.env.local scripts/episode.ts --sample <out-dir>
 *   npx tsx --env-file-if-exists=.env.local scripts/episode.ts --sample <out-dir> --stills
 *
 * --stills writes the poster, the caption and a few still frames of each format
 * (v-<second>.jpg, sq-<second>.jpg) and no video: enough to look at a change
 * without the minutes a video takes, and without ffmpeg.
 *
 * Input: one EpisodeCounts (src/lib/patientTest/journey.ts) as JSON: real counts
 * from one run of one task in one city. A pure renderer: it writes
 * vertical.mp4, square.mp4, poster.jpg and caption.txt and touches nothing else.
 * The build session stores, reviews and publishes the result.
 *
 * The counts scene shows the five outcomes of the clinics that got a result, and
 * under them how many clinics could not be tested.
 *
 * It refuses (exit 1) when any text would contain a clinic name from the run or
 * an AI product or company name, or when the counts do not add up. Invented
 * counts (`sample: true`) are stamped "SAMPLE" on every frame.
 *
 * Method: one HTML scene where everything is a function of the time t; puppeteer
 * sets t for each frame and takes its picture, and ffmpeg joins the frames
 * (see ffmpeg() below for where it is found). Same input, same video.
 * Rendering takes several minutes per format: it is for a reviewed episode, not
 * for every clinic.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { launchBrowser } from "../src/lib/sitetest/browser";
import { BRAND, markSvg } from "../src/lib/brand";
import type { EpisodeCounts } from "../src/lib/patientTest/journey";
import { SAMPLE_COUNTS } from "../src/lib/patientTest/fixtures";
import { outcomeMarkSvg } from "../src/lib/patientTest/marks";
import { captionText, episodeProblems, episodeText } from "../src/lib/patientTest/episodeText";

const FPS = 30;
const SECONDS = 24;
/** The poster is the counts scene, fully drawn. */
const POSTER_T = 20;
const PHOTO = path.join("src", "app", "(site)", "images", "banner-reception.jpg");

const fontFace = (family: string, file: string, weight: number) =>
  `@font-face{font-family:'${family}';font-weight:${weight};src:url(data:font/woff2;base64,${fs.readFileSync(path.join("node_modules", "@fontsource", file)).toString("base64")}) format('woff2')}`;

function html(e: EpisodeCounts, format: "vertical" | "square"): string {
  const t = episodeText(e);
  const W = 1080;
  const H = format === "vertical" ? 1920 : 1080;
  const v = format === "vertical";
  const photo = fs.readFileSync(PHOTO).toString("base64");
  const fonts = [
    ...[400, 700, 800].map((w) => fontFace("Atkinson Hyperlegible Next", `atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-${w}-normal.woff2`, w)),
    ...[400, 500, 600].map((w) => fontFace("Inter", `inter/files/inter-latin-${w}-normal.woff2`, w)),
  ].join("");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const max = Math.max(1, ...t.rows.map((r) => r.n));
  const rows = t.rows
    .map((r, k) => `<div class="row" id="row${k}"><div class="rowTop"><span class="mk">${outcomeMarkSvg(r.o, 3, { height: v ? 40 : 32, variant: "dark", slots: 3 })}</span><span class="word">${esc(r.word)}</span><span class="n">${r.n}</span></div><div class="track"><div class="bar" data-w="${(r.n / max) * 100}"></div></div></div>`)
    .join("");

  return `<!doctype html><html><head><meta charset="utf-8"><style>${fonts}
*{box-sizing:border-box;margin:0;padding:0}
body{width:${W}px;height:${H}px;background:${BRAND.ink};color:#fff;font-family:Inter,sans-serif;overflow:hidden;position:relative}
.scene{position:absolute;inset:0;opacity:0;display:flex;flex-direction:column;justify-content:center;padding:${v ? "160px 88px 240px" : "110px 88px 150px"}}
.eyebrow{font-size:${v ? 30 : 24}px;font-weight:600;letter-spacing:4px;text-transform:uppercase;color:${BRAND.blueOnDark}}
.head{font-family:'Atkinson Hyperlegible Next';font-weight:800;letter-spacing:-1px;line-height:1.02}
#s1 .photo{position:absolute;inset:0;background:url(data:image/jpeg;base64,${photo}) 70% 50%/cover;transform-origin:70% 50%}
#s1 .veil{position:absolute;inset:0;background:${BRAND.ink};opacity:.58}
#s1 .txt{position:relative;display:flex;flex-direction:column;gap:${v ? 32 : 24}px}
#s1 .head{font-size:${v ? 150 : 124}px}
#s1 .where{font-size:${v ? 38 : 32}px;color:${BRAND.line}}
.chip{position:absolute;left:64px;top:64px;display:flex;align-items:center;gap:16px;font-family:'Atkinson Hyperlegible Next';font-weight:700;font-size:${v ? 34 : 30}px;z-index:5}
.fine{position:absolute;left:88px;right:88px;bottom:${v ? 80 : 48}px;font-size:${v ? 24 : 20}px;line-height:1.4;color:${BRAND.listGrey};z-index:5}
.stamp{position:absolute;right:64px;top:62px;z-index:6;border:3px solid ${BRAND.amber};background:#fff6e8;color:${BRAND.amber};font-weight:600;font-size:${v ? 28 : 24}px;letter-spacing:3px;padding:10px 20px;border-radius:12px}
#s2{gap:${v ? 40 : 30}px}
.bubble{align-self:flex-start;max-width:${v ? 900 : 880}px;background:#fff;color:${BRAND.ink};border-radius:44px 44px 44px 10px;padding:${v ? "44px 52px" : "34px 42px"};font-family:'Atkinson Hyperlegible Next';font-weight:700;font-size:${v ? 64 : 54}px;line-height:1.22;min-height:${v ? 360 : 250}px}
.note{font-size:${v ? 38 : 32}px;line-height:1.4;color:${BRAND.line};max-width:860px}
#s3{align-items:center;gap:${v ? 56 : 32}px}
.browser{position:relative;width:${v ? 900 : 760}px;height:${v ? 640 : 470}px;border-radius:28px;background:#fff;overflow:hidden}
.bar0{height:${v ? 64 : 52}px;background:${BRAND.lineSoft};display:flex;align-items:center;padding:0 22px}
.bar0 i{display:block;width:46%;height:24px;border-radius:12px;background:#fff}
.wf{position:absolute;left:0;right:0;top:${v ? 64 : 52}px;bottom:0;padding:${v ? 40 : 30}px;opacity:0}
.g{background:${BRAND.line};border-radius:10px}
.wf1 .top{display:flex;justify-content:space-between;align-items:center}
.btn{border:4px solid ${BRAND.blue};border-radius:12px;width:${v ? 190 : 160}px;height:${v ? 64 : 54}px}
.opt{height:${v ? 92 : 66}px;border:3px solid ${BRAND.line};border-radius:14px;margin-bottom:${v ? 22 : 16}px}
.opt.on{border-color:${BRAND.blue};background:${BRAND.blueTint}}
.cal{display:grid;grid-template-columns:repeat(5,1fr);gap:${v ? 20 : 14}px}
.cal div{display:flex;flex-direction:column;gap:${v ? 16 : 12}px}
.cal b{display:block;height:20px;border-radius:8px;background:${BRAND.line};margin-bottom:6px}
.cal i{display:block;height:${v ? 58 : 44}px;border:3px solid ${BRAND.blue};border-radius:12px}
.ptr{position:absolute;width:${v ? 56 : 48}px;height:${v ? 56 : 48}px;z-index:4;opacity:0}
.ring{position:absolute;width:90px;height:90px;border-radius:50%;border:4px solid ${BRAND.blueOnDark};opacity:0;z-index:3}
.stop{font-size:${v ? 44 : 34}px;line-height:1.3;font-weight:600;text-align:center;max-width:900px;opacity:0}
#s4{gap:${v ? 36 : 14}px}
#s4 .head{font-size:${v ? 84 : 56}px}
.row{display:flex;flex-direction:column;gap:${v ? 12 : 8}px;opacity:0}
.rowTop{display:flex;align-items:center;gap:${v ? 28 : 22}px}
.mk svg{display:block}
.word{font-size:${v ? 38 : 28}px;font-weight:600;flex:1}
.n{font-family:'Atkinson Hyperlegible Next';font-weight:800;font-size:${v ? 68 : 44}px;line-height:1;color:${BRAND.blueOnDark};min-width:${v ? 120 : 90}px;text-align:right}
.track{height:${v ? 16 : 10}px;border-radius:9px;background:${BRAND.body2};overflow:hidden}
.bar{height:100%;width:0;background:${BRAND.blueOnDark};border-radius:9px}
.nt{font-size:${v ? 34 : 26}px;line-height:1.3;color:${BRAND.line};opacity:0}
#s5{gap:${v ? 40 : 28}px}
#s5 .head{font-size:${v ? 92 : 76}px}
.url{font-family:'Atkinson Hyperlegible Next';font-weight:800;font-size:${v ? 96 : 80}px;color:${BRAND.blueOnDark};letter-spacing:-1px}
.mark5 svg{display:block}
</style></head><body>
<div class="chip">${markSvg({ width: v ? 52 : 46, variant: "dark" })}In The Answer</div>
${e.sample ? `<div class="stamp">SAMPLE · INVENTED COUNTS</div>` : ""}
<div class="fine">${esc(t.disclaimer)}</div>

<section class="scene" id="s1"><div class="photo"></div><div class="veil"></div>
  <div class="txt"><span class="eyebrow">${esc(t.eyebrow)}</span><h1 class="head">${esc(t.question)}</h1><p class="where">${esc(t.where)}</p></div></section>

<section class="scene" id="s2"><span class="eyebrow">${esc(t.taskLabel)}</span><p class="bubble" id="bubble"></p><p class="note" id="tasknote">${esc(t.taskNote)}</p></section>

<section class="scene" id="s3">
  <div class="browser" id="browser"><div class="bar0"><i></i></div>
    <div class="wf wf1" id="wf1"><div class="top"><div class="g" style="width:220px;height:30px"></div><div class="btn" id="tgt1"></div></div>
      <div class="g" style="width:70%;height:42px;margin-top:${v ? 70 : 46}px"></div><div class="g" style="width:52%;height:42px;margin-top:18px"></div><div class="g" style="width:60%;height:20px;margin-top:34px"></div></div>
    <div class="wf wf2" id="wf2"><div class="g" style="width:40%;height:26px;margin-bottom:28px"></div><div class="opt"></div><div class="opt"></div><div class="opt" id="tgt2"></div><div class="opt"></div></div>
    <div class="wf wf3" id="wf3"><div class="g" style="width:36%;height:26px;margin-bottom:28px"></div><div class="cal">${[3, 3, 4, 0, 3].map((k) => `<div><b></b>${"<i></i>".repeat(k)}</div>`).join("")}</div></div>
    <div class="ring" id="ring"></div>
    <svg class="ptr" id="ptr" viewBox="0 0 24 24"><path d="M3 2 L3 20 L8 15 L11.5 22 L14.5 20.6 L11 13.8 L18 13.8 Z" fill="#fff" stroke="${BRAND.ink}" stroke-width="1.4" stroke-linejoin="round"/></svg>
  </div>
  <p class="stop" id="stop">${esc(t.stopNote)}</p>
</section>

<section class="scene" id="s4"><span class="eyebrow">${esc(t.date)}</span><h2 class="head">${esc(t.countsTitle)}</h2>${rows}<p class="nt" id="nt">${esc(t.notTested)}</p></section>

<section class="scene" id="s5"><span class="mark5">${markSvg({ width: v ? 150 : 120, variant: "dark" })}</span><h2 class="head">${esc(t.cta)}</h2><p class="url">${esc(t.url)}</p></section>

<script>
const TASK = ${JSON.stringify(t.task)};
const ROWS = ${t.rows.length};
const seg = (t, a, b) => Math.min(1, Math.max(0, (t - a) / (b - a)));
const ease = (x) => 1 - Math.pow(1 - x, 3);
const $ = (id) => document.getElementById(id);
const fade = (t, a, b, f = 0.4) => Math.min(seg(t, a, a + f), 1 - seg(t, b - f, b));
const lerp = (a, b, x) => a + (b - a) * x;
const SC = [["s1", 0, 3.2], ["s2", 3, 8.2], ["s3", 8, 14.2], ["s4", 14, 21.2], ["s5", 21, 24.01]];
function center(el) {
  const b = $("browser").getBoundingClientRect(), r = el.getBoundingClientRect();
  return [r.left - b.left + r.width * 0.55, r.top - b.top + r.height * 0.6];
}
window.render = (t) => {
  for (const [id, a, b] of SC) $(id).style.opacity = id === "s1" ? Math.min(1, 1 - seg(t, b - 0.4, b)) : fade(t, a, b);
  $("s1").querySelector(".photo").style.transform = "scale(" + (1 + 0.07 * seg(t, 0, 3.2)) + ")";
  // the task, typed
  $("bubble").textContent = "\\u201c" + TASK.slice(0, Math.round(TASK.length * seg(t, 3.5, 6))) + (t >= 6 ? "\\u201d" : "");
  $("tasknote").style.opacity = seg(t, 6.2, 6.8);
  // the agent: page 1, button; page 2, a reason; page 3, the calendar (no time chosen)
  const p = [[8.3, 9.9, "wf1", "tgt1"], [9.9, 11.5, "wf2", "tgt2"], [11.5, 14.2, "wf3", null]];
  let pos = null, click = -1;
  for (const [a, b, wf, tgt] of p) {
    $(wf).style.opacity = t >= a && t < b ? Math.min(1, seg(t, a, a + 0.25)) : 0;
    if (t >= a && t < b && tgt) {
      const end = center($(tgt));
      const x = ease(seg(t, a + 0.2, b - 0.5));
      pos = [lerp(120, end[0], x), lerp(${v ? 520 : 380}, end[1], x)];
      if (t > b - 0.45) click = seg(t, b - 0.45, b);
    }
    if (t >= a && t < b && !tgt) {
      const x = ease(seg(t, a + 0.2, a + 1.4));
      pos = [lerp(${v ? 700 : 600}, ${v ? 600 : 500}, x), lerp(${v ? 560 : 420}, ${v ? 470 : 350}, x)];
    }
  }
  const ptr = $("ptr");
  if (pos) { ptr.style.opacity = 1; ptr.style.left = pos[0] - 8 + "px"; ptr.style.top = pos[1] - 4 + "px"; } else ptr.style.opacity = 0;
  const ring = $("ring");
  if (click >= 0 && pos) { ring.style.opacity = 1 - click; ring.style.left = pos[0] - 45 + "px"; ring.style.top = pos[1] - 45 + "px"; ring.style.transform = "scale(" + (0.4 + click) + ")"; } else ring.style.opacity = 0;
  // the reason is chosen only when the pointer presses it
  $("tgt2").classList.toggle("on", t >= 11.2);
  $("stop").style.opacity = seg(t, 12, 12.5);
  // the counts: rows in turn, each bar drawn once; then how many could not be tested
  for (let k = 0; k < ROWS; k++) {
    const a = 14.6 + k * 0.45;
    $("row" + k).style.opacity = seg(t, a, a + 0.35);
    const bar = $("row" + k).querySelector(".bar");
    bar.style.width = (parseFloat(bar.dataset.w) * ease(seg(t, a + 0.1, a + 0.9))) + "%";
  }
  $("nt").style.opacity = seg(t, 14.6 + ROWS * 0.45 + 0.3, 14.6 + ROWS * 0.45 + 0.7);
};
window.render(0);
</script></body></html>`;
}

/**
 * ffmpeg is not a dependency of the site (its package downloads a large binary on every install,
 * which a Vercel build does not need). Where episodes are rendered, set FFMPEG_PATH, or install it
 * with `npm i --no-save ffmpeg-static`, or have ffmpeg on the PATH.
 */
function ffmpeg(): string {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try {
    const p = createRequire(path.resolve("package.json"))("ffmpeg-static") as string | null;
    if (p && fs.existsSync(p)) return p;
  } catch {
    // not installed here; fall back to the PATH
  }
  return "ffmpeg";
}

async function encode(frames: AsyncGenerator<Buffer>, out: string) {
  const ff = spawn(ffmpeg(), ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-preset", "medium", "-movflags", "+faststart", out], { stdio: ["pipe", "inherit", "inherit"] });
  const done = new Promise<void>((res, rej) => ff.on("close", (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exited ${code}`)))));
  for await (const f of frames) {
    if (!ff.stdin.write(f)) await new Promise((r) => ff.stdin.once("drain", r));
  }
  ff.stdin.end();
  await done;
}

/** Seconds of the film worth a still: the opening, the task, the agent at work, the stop, the counts, the close. */
const STILLS = [1.5, 5, 10, 13, 17, POSTER_T, 22.5];

async function main() {
  const [a, outDir, mode] = process.argv.slice(2);
  if (!a || !outDir || (mode && mode !== "--stills")) {
    console.error("usage: episode.ts <counts.json | --sample> <out-dir> [--stills]");
    process.exit(2);
  }
  const stillsOnly = mode === "--stills";
  const e: EpisodeCounts = a === "--sample" ? SAMPLE_COUNTS : JSON.parse(fs.readFileSync(a, "utf8"));
  const problems = episodeProblems(e);
  if (problems.length) {
    console.error(`refused: ${problems.join("; ")}`);
    process.exit(1);
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "caption.txt"), captionText(e) + "\n");

  const browser = await launchBrowser();
  try {
    for (const format of ["vertical", "square"] as const) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1080, height: format === "vertical" ? 1920 : 1080, deviceScaleFactor: 1 });
      await page.setContent(html(e, format), { waitUntil: "load", timeout: 120000 });
      await page.evaluate(() => document.fonts.ready);
      const still = async (t: number, file: string) => {
        await page.evaluate((x) => (window as unknown as { render: (t: number) => void }).render(x), t);
        await page.screenshot({ path: path.join(outDir, file) as `${string}.jpg`, type: "jpeg", quality: 92 });
        console.log(path.join(outDir, file));
      };
      if (stillsOnly) {
        for (const t of STILLS) await still(t, `${format === "vertical" ? "v" : "sq"}-${t}.jpg`);
        if (format === "vertical") await still(POSTER_T, "poster.jpg");
        await page.close();
        continue;
      }
      const total = FPS * SECONDS;
      async function* frames() {
        for (let f = 0; f < total; f++) {
          await page.evaluate((t) => (window as unknown as { render: (t: number) => void }).render(t), f / FPS);
          yield Buffer.from(await page.screenshot({ type: "jpeg", quality: 92, optimizeForSpeed: true, captureBeyondViewport: false }));
        }
      }
      const out = path.join(outDir, `${format}.mp4`);
      await encode(frames(), out);
      console.log(out);
      if (format === "vertical") {
        await page.evaluate((t) => (window as unknown as { render: (t: number) => void }).render(t), POSTER_T);
        await page.screenshot({ path: path.join(outDir, "poster.jpg") as `${string}.jpg`, type: "jpeg", quality: 92 });
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

main();
