/**
 * Draws the screenshots of the invented sample clinics used by the sample clips
 * (src/lib/patientTest/fixtures.ts): three made-up dental websites and a made-up
 * booking page, each marked "Invented sample website". No real clinic's site
 * is ever used for a sample.
 *
 *   npx tsx --env-file-if-exists=.env.local scripts/sample-clip-shots.ts
 *
 * Writes src/app/c/_sample/1.jpg to 11.jpg (1280x800).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { launchBrowser } from "../src/lib/sitetest/browser";

const OUT = path.join("src", "app", "c", "_sample");

const base = (accent: string) => `
*{box-sizing:border-box;margin:0;padding:0}
body{width:1280px;height:800px;font-family:Georgia,serif;color:#23302f;background:#fbfaf7;overflow:hidden;position:relative}
.ribbon{position:absolute;right:0;bottom:0;background:#23302f;color:#fff;font:600 13px system-ui,sans-serif;padding:6px 12px;letter-spacing:.5px}
nav{height:84px;display:flex;align-items:center;justify-content:space-between;padding:0 56px;border-bottom:1px solid #e4e0d8;background:#fff}
.logo{font-size:26px;font-weight:700;color:${accent}}
.links{display:flex;gap:30px;align-items:center;font:500 16px system-ui,sans-serif}
.btn{background:${accent};color:#fff;padding:12px 22px;border-radius:6px;font:600 16px system-ui,sans-serif}
h1{font-size:52px;line-height:1.1;font-weight:400}
p{font:400 18px/1.6 system-ui,sans-serif;color:#4b5654}
`;

const dentalHome = `<style>${base("#1f5f5b")}
.hero{display:flex;gap:48px;padding:72px 56px}.hero>div{flex:1}
.ph{flex:1;height:420px;border-radius:12px;background:#dfe7e3}
.hours{margin-top:28px;font:500 16px/1.7 system-ui,sans-serif}</style>
<nav><div class="logo">Sample Dental Studio</div><div class="links"><span>About</span><span>Services</span><span>Our team</span><span>Contact</span><span class="btn">Book online</span></div></nav>
<div class="hero"><div><h1>Gentle dental care in the heart of town</h1><p style="margin-top:20px">Now accepting new patients. Emergency visits offered.</p>
<div class="hours">Monday to Friday, 8:00 to 6:00</div>
<p style="margin-top:22px"><u>New patient form (PDF)</u></p></div><div class="ph"></div></div>
<div class="ribbon">INVENTED SAMPLE WEBSITE</div>`;

const provider = (step: "reason" | "emergency" | "calendar") => {
  const reasons = ["New patient exam", "Cleaning", "Emergency visit", "Consultation"];
  const left = `<div class="col"><h2>Reason for visit</h2>${reasons
    .map((r) => `<div class="opt${(step !== "reason" && r === "Emergency visit") ? " on" : ""}">${r}</div>`)
    .join("")}</div>`;
  const days = ["Thu", "Fri", "Sat", "Sun", "Mon"];
  const cal = step === "calendar"
    ? `<div class="cal"><h2>Choose a time</h2><div class="grid">${days
        .map((d) => `<div class="day"><b>${d}</b>${(d === "Sat" ? ["9:00", "9:30", "10:30", "11:00"] : d === "Sun" ? [] : ["8:00", "1:30", "4:00"])
          .map((t) => `<span>${t}</span>`).join("") || "<i>Closed</i>"}</div>`)
        .join("")}</div></div>`
    : `<div class="cal muted"><h2>Choose a time</h2><p>Pick a reason first.</p></div>`;
  return `<style>${base("#3a4fb0")}
body{background:#f4f5fa;font-family:system-ui,sans-serif}
.top{height:72px;display:flex;align-items:center;padding:0 56px;background:#fff;border-bottom:1px solid #dde0ea;font:600 18px system-ui}
.wrap{display:flex;gap:40px;padding:48px 56px}
.col{flex:0 0 520px;display:flex;flex-direction:column;gap:14px}
h2{font:600 22px system-ui;margin-bottom:8px}
.opt{background:#fff;border:1.5px solid #cfd4e4;border-radius:10px;padding:20px 22px;font:500 18px system-ui}
.opt.on{border-color:#3a4fb0;background:#eef1ff}
.cal{flex:1;background:#fff;border:1.5px solid #dde0ea;border-radius:12px;padding:26px}
.cal.muted p{margin-top:12px}
.grid{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin-top:8px}
.day{display:flex;flex-direction:column;gap:10px;align-items:stretch;font:500 16px system-ui}
.day b{text-align:center;padding-bottom:6px;border-bottom:1px solid #e3e6ef}
.day span{border:1.5px solid #3a4fb0;color:#3a4fb0;border-radius:8px;padding:10px 0;text-align:center}
.day i{color:#8a90a3;text-align:center;font-style:normal}</style>
<div class="top">Sample booking provider &middot; Sample Dental Studio</div>
<div class="wrap">${left}${cal}</div>
<div class="ribbon">INVENTED SAMPLE WEBSITE</div>`;
};

const familyPage = (which: "home" | "contact" | "services") => `<style>${base("#7a3b2e")}
.body{padding:64px 56px;display:flex;gap:48px}.body>div{flex:1}
.img{width:360px;height:150px;border-radius:8px;background:#ece4dc;display:flex;align-items:center;justify-content:center;color:#a08b7c;font:500 14px system-ui}
ul{margin-top:18px;font:400 19px/2 system-ui,sans-serif;padding-left:22px}</style>
<nav><div class="logo">Sample Family Dental</div><div class="links"><span>Home</span><span>Services</span><span>Contact</span></div></nav>
<div class="body">${
  which === "home"
    ? `<div><h1>Your family's smile, our care</h1><p style="margin-top:20px">Serving families for years.</p></div><div><p>Our hours</p><div class="img" style="margin-top:10px">[hours shown as a picture]</div></div>`
    : which === "contact"
      ? `<div><h1>Contact us</h1><p style="margin-top:20px">Call us to book: (555) 010-0199</p><p>12 Sample Street</p></div><div style="height:360px;border-radius:12px;background:#e6e9e4"></div>`
      : `<div><h1>Our services</h1><ul><li>Cleanings</li><li>Fillings</li><li>Whitening</li></ul></div><div></div>`
}</div>
<div class="ribbon">INVENTED SAMPLE WEBSITE</div>`;

/** A third invented clinic with no way to book at all: no booking link, no form and no phone number in words. */
const smilePage = (which: "home" | "visit" | "contact") => `<style>${base("#2f4f8a")}
.body{padding:64px 56px;display:flex;gap:48px}.body>div{flex:1}
.img{width:360px;height:150px;border-radius:8px;background:#e3e7ef;display:flex;align-items:center;justify-content:center;color:#7d879b;font:500 14px system-ui}</style>
<nav><div class="logo">Sample Smile Centre</div><div class="links"><span>Home</span><span>Visit us</span><span>Contact</span></div></nav>
<div class="body">${
  which === "home"
    ? `<div><h1>A brighter smile for the whole family</h1><p style="margin-top:20px">Walk-ins welcome.</p></div><div><p>Opening hours</p><div class="img" style="margin-top:10px">[hours shown as a picture]</div></div>`
    : which === "visit"
      ? `<div><h1>Visit us</h1><p style="margin-top:20px">40 Sample Avenue</p><p>Parking behind the building.</p></div><div style="height:360px;border-radius:12px;background:#e6e9ee"></div>`
      : `<div><h1>Contact</h1><p style="margin-top:20px">Drop in at the front desk during opening hours.</p><p>40 Sample Avenue</p></div><div></div>`
}</div>
<div class="ribbon">INVENTED SAMPLE WEBSITE</div>`;

const PAGES: string[] = [
  dentalHome, // 1: home page (the player draws the focus box on "Book online")
  dentalHome, // 2: not used by a sample any more; kept so the numbers of the others stay
  provider("reason"), // 3: booking page
  provider("emergency"), // 4: not used by a sample any more
  provider("calendar"), // 5: Saturday times shown, none chosen
  familyPage("home"), // 6
  familyPage("contact"), // 7: a phone number only
  familyPage("services"), // 8
  smilePage("home"), // 9
  smilePage("visit"), // 10
  smilePage("contact"), // 11: no phone number, no form
];

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  const browser = await launchBrowser();
  try {
    for (const [i, html] of PAGES.entries()) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
      await page.setContent(`<!doctype html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`, { waitUntil: "load" });
      const out = path.join(OUT, `${i + 1}.jpg`) as `${string}.jpg`;
      await page.screenshot({ path: out, type: "jpeg", quality: 82 });
      console.log(out);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
main();
