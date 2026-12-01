import type { Browser, CDPSession, Frame as PFrame, Page } from "puppeteer-core";
import { assertPublicUrl, isPrivateHost } from "../adapters/http";
import { normalizeSpace } from "../site/parse";
import { launchBrowser } from "../sitetest/browser";
import { siteKey, type RawElement, type RawField, type RawForm, type RawPage } from "./classify";
import { AGENT_USER_AGENT, type Policy, type Refused } from "./policy";
import { TEXT_KEPT } from "./types";

/**
 * The agent's browser, as the runner sees it: open an address, press one
 * control, describe the page, take a picture. Two things can stand behind it:
 * headless Chromium (here), and a light reader without scripts that the tests
 * use (lightBrowser.ts). The runner, the limits and the rules are the same
 * code for both.
 *
 * What this browser cannot do, by construction: there is no method to type, to
 * choose from a list or to send a form. Under that, three more layers:
 *   1. every request that is not a plain read is cancelled before it leaves
 *      (policy.request);
 *   2. inside every page, sending a form is switched off and sockets cannot
 *      open (HOOKS_JS, installed before any of the page's own scripts run);
 *   3. the tab's own page changes only where policy.document allows.
 */

export interface NavResult {
  ok: boolean;
  /** Where the tab is now. */
  url: string;
  status: number | null;
  /** The tab shows another page than before. */
  navigated: boolean;
  /** The rule that stopped it, when one did. */
  refused?: Refused;
  error?: string;
}

export interface BrowserSession {
  goto(url: string, timeoutMs: number): Promise<NavResult>;
  /** Press a control by the handle the page description gave it. */
  press(ref: string, timeoutMs: number): Promise<NavResult>;
  snapshot(): Promise<RawPage>;
  screenshot(): Promise<Buffer | null>;
  close(): Promise<void>;
}

export interface OpenOptions {
  policy: Policy;
  /** Test sites on this machine (host:port), named by the test that started them. The only private addresses the browser will reach. */
  testHosts: string[];
  /** Called with each frame of the screen recording that is kept. */
  onFrame?: (jpeg: Buffer) => void;
  /** At least this long between two frames kept. */
  frameGapMs?: number;
}

export type BrowserFactory = (o: OpenOptions) => Promise<BrowserSession>;

// ---------------------------------------------------------------------------
// Code that runs inside the page. Plain JavaScript in strings: the bundler adds
// helpers to compiled functions that do not exist inside a page.
// ---------------------------------------------------------------------------

/** Installed in every frame before the page's own scripts: nothing is sent from a form, no socket opens, no window opens out of sight. */
export const HOOKS_JS = `(() => {
  if (window.__itaHooks) return;
  window.__itaHooks = true;
  const stopped = (window.__itaStopped = []);
  const note = (s) => { try { if (stopped.length < 50) stopped.push(String(s).slice(0, 300)); } catch (e) {} };
  const formNote = (f) => note("form " + ((f && f.getAttribute && f.getAttribute("method")) || "get").toLowerCase() + " " + ((f && f.action) || ""));
  window.addEventListener("submit", (e) => { e.preventDefault(); e.stopImmediatePropagation(); formNote(e.target); }, true);
  try {
    HTMLFormElement.prototype.submit = function () { formNote(this); };
    HTMLFormElement.prototype.requestSubmit = function () { formNote(this); };
  } catch (e) {}
  try {
    window.WebSocket = function (url) { note("socket " + url); throw new DOMException("not available", "SecurityError"); };
  } catch (e) {}
  try { navigator.sendBeacon = function () { return false; }; } catch (e) {}
  try { window.open = function (url) { if (url) { try { location.href = url; } catch (e) {} } return null; }; } catch (e) {}
})();`;

/** Describes one frame: text, interactive elements (each given a handle), forms, a calendar if one is drawn. */
export const DESCRIBE_JS = `((frameIndex, formOffset) => {
  const clean = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
  const hintOf = (el) => {
    let out = ""; let n = el;
    for (let i = 0; i < 4 && n && n.nodeType === 1; i++, n = n.parentElement) {
      out += " " + (n.id || "") + " " + (typeof n.className === "string" ? n.className : "") + " " + (n.getAttribute("role") || "")
        + " " + Array.from(n.attributes).filter((a) => a.name.indexOf("data-") === 0).map((a) => a.name).join(" ");
    }
    if (el.hasAttribute("onclick")) out += " onclick";
    return out.toLowerCase().replace(/\\s+/g, " ").slice(0, 400);
  };
  const labelOf = (el) => clean(el.innerText || el.textContent) || clean(el.getAttribute("aria-label")) || clean(el.value) || clean(el.getAttribute("title"))
    || clean(((el.querySelector && el.querySelector("img[alt]")) || {}).alt);
  const fieldLabel = (el) => {
    let t = "";
    if (el.id) { try { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) t = l.innerText; } catch (e) {} }
    if (!t) { const l = el.closest("label"); if (l) t = l.innerText; }
    return clean(t || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "");
  };
  const NOT_FIELDS = ["hidden", "submit", "button", "image", "reset"];
  const typeOf = (el) => el.tagName === "TEXTAREA" ? "textarea" : el.tagName === "SELECT" ? "select" : (el.getAttribute("type") || "text").toLowerCase();
  const fieldOf = (el) => {
    const f = { type: typeOf(el), name: (el.getAttribute("name") || "").slice(0, 60), label: fieldLabel(el).slice(0, 80) };
    if (el.tagName === "SELECT") f.options = Array.from(el.options).slice(0, 15).map((o) => clean(o.text).slice(0, 60)).filter(Boolean);
    return f;
  };
  // the heading a form sits under: its own legend or heading, else the nearest heading above it
  const headingOf = (f) => {
    const own = f.querySelector("legend, h1, h2, h3, h4");
    if (own) return clean(own.innerText).slice(0, 120);
    let n = f;
    for (let up = 0; up < 4 && n; up++, n = n.parentElement) {
      for (let p = n.previousElementSibling; p; p = p.previousElementSibling) {
        if (/^H[1-4]$/.test(p.tagName)) return clean(p.innerText).slice(0, 120);
      }
    }
    return clean(f.getAttribute("aria-label") || "").slice(0, 120);
  };
  // a field kept out of sight of people (a trap for bots) is not one a person fills
  const isField = (el) => NOT_FIELDS.indexOf(typeOf(el)) < 0 && visible(el) && !el.closest('[aria-hidden="true"]');
  const allForms = Array.from(document.forms);
  const forms = allForms.map((f, i) => {
    const sub = f.querySelector("button[type=submit], input[type=submit], button:not([type])");
    return {
      index: formOffset + i, frame: frameIndex, method: (f.getAttribute("method") || "get").toLowerCase(), action: f.action || null,
      fields: Array.from(f.querySelectorAll("input, textarea, select")).filter(isField).map(fieldOf),
      submitLabel: sub ? labelOf(sub).slice(0, 80) : "", text: clean(f.innerText).slice(0, 400),
      hint: hintOf(f) + (f.getAttribute("role") === "search" ? " search" : ""), heading: headingOf(f),
    };
  });
  const looseFields = Array.from(document.querySelectorAll("input, textarea, select")).filter((el) => !el.closest("form") && isField(el)).map(fieldOf);
  const sel = "a[href], button, summary, input[type=button], input[type=submit], input[type=image], input[type=reset], input[type=radio], input[type=checkbox],"
    + " [role=button], [role=link], [role=tab], [role=menuitem], [role=gridcell], [onclick], option";
  const elements = []; let k = 0;
  document.querySelectorAll(sel).forEach((el) => {
    if (elements.length >= 600) return;
    const tag = el.tagName.toLowerCase();
    if (tag !== "option" && !visible(el)) return;
    const ref = "f" + frameIndex + ":" + (k++);
    el.setAttribute("data-ita-ref", ref);
    const f = el.closest("form");
    let type = el.getAttribute("type");
    if (tag === "button" && !type && f) type = "submit"; // a button in a form sends it unless it says otherwise
    let text = labelOf(el);
    if (tag === "input" && (el.type === "radio" || el.type === "checkbox")) text = fieldLabel(el) || clean(el.value);
    elements.push({
      ref, frame: frameIndex, tag, type: type ? type.toLowerCase() : null, role: el.getAttribute("role"), text: text.slice(0, 120),
      href: tag === "a" ? el.href : null, download: tag === "a" && el.hasAttribute("download"),
      disabled: !!el.disabled || el.getAttribute("aria-disabled") === "true", visible: true,
      formIndex: f ? formOffset + allForms.indexOf(f) : null, hint: hintOf(el),
    });
  });
  let cells = 0, inPatientForm = false;
  document.querySelectorAll('[class*="calendar" i], [class*="datepicker" i], [class*="date-picker" i], [role=grid], table').forEach((box) => {
    let n = 0;
    box.querySelectorAll("td, button, a, [role=gridcell], div, span").forEach((c) => {
      if (c.children.length === 0 && /^([1-9]|[12]\\d|3[01])$/.test(clean(c.textContent)) && visible(c)) n++;
    });
    if (n >= 14 && n > cells) {
      cells = n;
      const f = box.closest("form");
      inPatientForm = !!f && f.querySelectorAll("input[type=text], input[type=email], input[type=tel], input:not([type]), textarea").length >= 2;
    }
  });
  const h1 = document.querySelector("h1");
  return {
    url: location.href, title: document.title || "", text: ((document.body && document.body.innerText) || "").slice(0, 60000), h1: clean(h1 ? h1.innerText : "").slice(0, 200),
    elements, forms, looseFields, calendar: { cells, inPatientForm },
    embeds: Array.from(document.querySelectorAll("script[src], iframe[src]")).map((e) => e.src).join(" ").toLowerCase().slice(0, 4000),
    stoppedInPage: (window.__itaStopped || []).slice(0, 50),
  };
})`;

interface Described {
  url: string; title: string; text: string; h1: string; elements: RawElement[]; forms: RawForm[]; looseFields: RawField[];
  calendar: { cells: number; inPatientForm: boolean }; embeds: string; stoppedInPage: string[];
}

// ---------------------------------------------------------------------------
// Headless Chromium
// ---------------------------------------------------------------------------

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Blocks every address that is not public, except the test sites a test named. */
function hostGuard(testHosts: string[]): (url: string) => Promise<boolean> {
  const byHost = new Map<string, Promise<boolean>>();
  return async (url: string) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return true;
    }
    if (u.protocol === "data:" || u.protocol === "blob:" || u.protocol === "about:") return false;
    if (u.protocol !== "http:" && u.protocol !== "https:") return true; // file:, ftp:, chrome:, ws: ...
    if (testHosts.includes(siteKey(url) ?? "")) return false;
    if (isPrivateHost(u.hostname)) return true;
    let verdict = byHost.get(u.hostname);
    if (!verdict) {
      verdict = assertPublicUrl(`${u.protocol}//${u.host}/`).then(() => false, () => true);
      byHost.set(u.hostname, verdict);
    }
    return verdict;
  };
}

class ChromiumSession implements BrowserSession {
  private lastRefusal: Refused | null = null;
  private lastStatus: number | null = null;
  private seenStopped = 0;
  private closed = false;

  private constructor(private browser: Browser, private page: Page, private cdp: CDPSession | null, private o: OpenOptions) {}

  static async open(o: OpenOptions): Promise<ChromiumSession> {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await page.setUserAgent(AGENT_USER_AGENT);
      await page.setViewport({ width: 1280, height: 800 });
      await page.evaluateOnNewDocument(HOOKS_JS);
      page.on("dialog", (d) => void d.dismiss().catch(() => {}));
      // a window a page opens anyway is closed at once: the agent has one tab
      browser.on("targetcreated", (t) => {
        void (async () => {
          const p = t.type() === "page" ? await t.page().catch(() => null) : null;
          if (p && p !== page) await p.close().catch(() => {});
        })();
      });
      let cdp: CDPSession | null = null;
      try {
        cdp = await page.createCDPSession();
        await cdp.send("Browser.setDownloadBehavior", { behavior: "deny" }).catch(() => {});
      } catch {
        cdp = null;
      }
      const s = new ChromiumSession(browser, page, cdp, o);
      await s.intercept();
      await s.record();
      return s;
    } catch (e) {
      await browser.close().catch(() => {});
      throw e;
    }
  }

  /** Every request the tab makes passes here first. */
  private async intercept() {
    const blocked = hostGuard(this.o.testHosts);
    const { policy } = this.o;
    await this.page.setRequestInterception(true);
    this.page.on("request", (req) => {
      if (req.isInterceptResolutionHandled()) return;
      void (async () => {
        const url = req.url();
        if (/^(data|blob|about):/i.test(url)) return req.continue();
        if (!policy.request(req.method(), url, req.resourceType())) return req.abort("blockedbyclient");
        if (await blocked(url)) return req.abort("blockedbyclient");
        if (req.resourceType() === "document" && req.frame() === this.page.mainFrame()) {
          const d = await policy.document(url);
          if (!d.ok) {
            this.lastRefusal = d;
            return req.abort("blockedbyclient");
          }
        }
        return req.continue();
      })().catch(() => {
        void req.abort("blockedbyclient").catch(() => {});
      });
    });
    this.page.on("response", (res) => {
      if (res.request().resourceType() === "document" && res.frame() === this.page.mainFrame()) this.lastStatus = res.status();
    });
  }

  /** The screen recording: frames from the browser's own screencast, thinned to one every so often. */
  private async record() {
    if (!this.cdp || !this.o.onFrame) return;
    const gap = this.o.frameGapMs ?? 1500;
    let last = 0;
    this.cdp.on("Page.screencastFrame", (f: { data: string; sessionId: number }) => {
      void this.cdp?.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
      const now = Date.now();
      if (now - last < gap) return;
      last = now;
      try {
        this.o.onFrame?.(Buffer.from(f.data, "base64"));
      } catch {
        /* a frame that cannot be kept is not worth a run */
      }
    });
    await this.cdp.send("Page.startScreencast", { format: "jpeg", quality: 55, maxWidth: 1280, maxHeight: 800, everyNthFrame: 1 }).catch(() => {});
  }

  private async settle(timeoutMs: number) {
    await this.page.waitForNetworkIdle({ idleTime: 500, timeout: Math.max(500, Math.min(timeoutMs, 5000)) }).catch(() => {});
  }

  async goto(url: string, timeoutMs: number): Promise<NavResult> {
    const before = this.page.url();
    this.lastRefusal = null;
    this.lastStatus = null;
    try {
      const res = await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
      await this.settle(timeoutMs);
      return { ok: true, url: this.page.url(), status: res?.status() ?? this.lastStatus, navigated: this.page.url() !== before };
    } catch (e) {
      if (this.lastRefusal) return { ok: false, url: this.page.url(), status: null, navigated: false, refused: this.lastRefusal };
      return { ok: false, url: this.page.url(), status: this.lastStatus, navigated: this.page.url() !== before, error: (e as Error).message.slice(0, 200) };
    }
  }

  private frameOf(ref: string): PFrame | null {
    const i = Number(ref.slice(1, ref.indexOf(":")));
    return this.readFrames[i] ?? null;
  }

  async press(ref: string, timeoutMs: number): Promise<NavResult> {
    const before = this.page.url();
    this.lastRefusal = null;
    const frame = this.frameOf(ref);
    try {
      if (!frame || !/^f\d+:\d+$/.test(ref)) return { ok: false, url: before, status: null, navigated: false, error: "the control is no longer on the page" };
      const find = `document.querySelector('[data-ita-ref="${ref}"]')`;
      if (!(await frame.evaluate(`!!${find}`))) return { ok: false, url: before, status: null, navigated: false, error: "the control is no longer on the page" };
      const moved = this.page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: Math.min(timeoutMs, 4000) }).then(() => true, () => false);
      // A click as the page's own scripts see one. No pointer is moved and no key is pressed.
      await frame.evaluate(`${find}.click()`);
      await Promise.race([moved, wait(1200)]);
      await this.settle(timeoutMs);
      const refused = this.lastRefusal as Refused | null;
      if (refused) return { ok: false, url: this.page.url(), status: null, navigated: false, refused };
      return { ok: true, url: this.page.url(), status: this.lastStatus, navigated: this.page.url() !== before };
    } catch (e) {
      const refused = this.lastRefusal as Refused | null;
      if (refused) return { ok: false, url: this.page.url(), status: null, navigated: false, refused };
      return { ok: false, url: this.page.url(), status: null, navigated: this.page.url() !== before, error: (e as Error).message.slice(0, 200) };
    }
  }

  /** The frames of the last description, by the number in a handle. */
  private readFrames: PFrame[] = [];

  async snapshot(): Promise<RawPage> {
    const main = this.page.mainFrame();
    const frames: PFrame[] = [main];
    for (const f of this.page.frames()) {
      if (f === main || frames.length >= 6) continue;
      const u = f.url();
      if (/^https?:/i.test(u) && (await this.o.policy.mayRead(u))) frames.push(f);
    }
    this.readFrames = frames;
    const parts: Described[] = [];
    let formOffset = 0;
    for (let i = 0; i < frames.length; i++) {
      const d = (await frames[i].evaluate(`${DESCRIBE_JS}(${i}, ${formOffset})`).catch(() => null)) as Described | null;
      if (!d) continue;
      parts.push(d);
      formOffset += d.forms.length;
    }
    const first = parts[0];
    const stopped = parts.flatMap((p) => p.stoppedInPage);
    // what the hooks inside the page stopped since the last look goes on the same record as cancelled requests
    for (const s of stopped.slice(this.seenStopped)) {
      const [kind, ...rest] = s.split(" ");
      if (kind === "socket") this.o.policy.note("SOCKET", rest.join(" "), "websocket");
      else if (kind === "form") this.o.policy.note(`FORM ${(rest[0] ?? "get").toUpperCase()}`, rest.slice(1).join(" ") || this.page.url(), "form");
    }
    this.seenStopped = stopped.length;
    return {
      url: this.page.url(),
      title: first?.title ?? "",
      status: this.lastStatus,
      text: normalizeSpace(parts.map((p) => p.text).join("\n")).slice(0, TEXT_KEPT),
      h1: first?.h1 ?? "",
      elements: parts.flatMap((p) => p.elements),
      forms: parts.flatMap((p) => p.forms),
      looseFields: parts.flatMap((p) => p.looseFields),
      calendar: parts.reduce<{ cells: number; inPatientForm: boolean }>((a, p) => (p.calendar.cells > a.cells ? p.calendar : a), { cells: 0, inPatientForm: false }),
      embeds: parts.map((p) => p.embeds).join(" "),
      stoppedInPage: stopped,
    };
  }

  async screenshot(): Promise<Buffer | null> {
    try {
      return Buffer.from(await this.page.screenshot({ type: "jpeg", quality: 70 }));
    } catch {
      return null;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.cdp?.send("Page.stopScreencast").catch(() => {});
    await this.browser.close().catch(() => {});
  }
}

/** The real browser: headless Chromium, as the site test and the PDFs use it. */
export const chromiumBrowser: BrowserFactory = (o) => ChromiumSession.open(o);
