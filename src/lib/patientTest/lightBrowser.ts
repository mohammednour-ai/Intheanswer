import * as cheerio from "cheerio";
import { parsePage } from "../site/parse";
import type { RawElement, RawField, RawForm, RawPage } from "./classify";
import { siteKey } from "./classify";
import type { BrowserFactory, BrowserSession, NavResult, OpenOptions } from "./browser";
import { AGENT_USER_AGENT } from "./policy";
import { TEXT_KEPT } from "./types";

/**
 * A browser without scripts, for the tests: it reads a page's HTML and acts on
 * a press the way a real browser would for the plain cases.
 *
 *   a link                      opens its address
 *   an element with data-goto   opens that address (stands for a button whose script changes the page)
 *   an element with data-post   makes a POST to that address (stands for a script that sends or holds something)
 *   a submit control            sends its form
 *
 * So if the runner ever pressed a time slot or a submit button, this browser
 * would try to send exactly what a real one would, and the test server would
 * count it. Every request it makes goes through the same policy as the real
 * browser's: that is what cancels it.
 *
 * It only reaches the test sites named by the test. It is not used for real
 * sites: a clinic's booking tool usually needs scripts, and a reader without
 * them would report "no way to book" where there is one.
 */

/** A one-pixel JPEG, so a step has a picture to store. */
const TINY_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=",
  "base64",
);

type El = ReturnType<cheerio.CheerioAPI>;
const NOT_FIELDS = new Set(["hidden", "submit", "button", "image", "reset"]);
const clean = (s: string | undefined | null) => (s ?? "").replace(/\s+/g, " ").trim();

class LightSession implements BrowserSession {
  private url = "about:blank";
  private status: number | null = null;
  private html = "";
  private $: cheerio.CheerioAPI = cheerio.load("");
  private stopped: string[] = [];

  constructor(private o: OpenOptions) {}

  private async read(method: string, url: string, type: string, timeoutMs: number): Promise<Response | null> {
    if (!this.o.testHosts.includes(siteKey(url) ?? "")) throw new Error(`the light browser only reaches test sites, not ${siteKey(url)}`);
    if (!this.o.policy.request(method, url, type)) return null; // cancelled before it leaves
    return fetch(url, { method, redirect: "manual", headers: { "user-agent": AGENT_USER_AGENT }, signal: AbortSignal.timeout(Math.max(1, timeoutMs)) });
  }

  async goto(url: string, timeoutMs: number): Promise<NavResult> {
    const before = this.url;
    let current = url;
    try {
      for (let hop = 0; hop < 6; hop++) {
        const d = await this.o.policy.document(current);
        if (!d.ok) return { ok: false, url: this.url, status: null, navigated: false, refused: d };
        const res = await this.read("GET", current, "document", timeoutMs);
        if (!res) return { ok: false, url: this.url, status: null, navigated: false, error: "cancelled" };
        const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
        if (loc) {
          await res.body?.cancel().catch(() => {});
          current = new URL(loc, current).toString();
          continue;
        }
        this.html = await res.text();
        this.$ = cheerio.load(this.html);
        this.url = current;
        this.status = res.status;
        return { ok: true, url: this.url, status: res.status, navigated: this.url !== before };
      }
      return { ok: false, url: this.url, status: null, navigated: false, error: "too many redirects" };
    } catch (e) {
      return { ok: false, url: this.url, status: null, navigated: false, error: (e as Error).message.slice(0, 200) };
    }
  }

  async press(ref: string, timeoutMs: number): Promise<NavResult> {
    const el = this.$(`[data-ita-ref="${ref}"]`).first();
    const still: NavResult = { ok: true, url: this.url, status: this.status, navigated: false };
    if (!el.length) return { ...still, ok: false, error: "the control is no longer on the page" };
    const abs = (v: string) => new URL(v, this.url).toString();
    const tag = (el.prop("tagName") ?? "").toLowerCase();
    const post = el.attr("data-post");
    if (post) {
      await this.read("POST", abs(post), "fetch", timeoutMs).then((r) => r?.body?.cancel()).catch(() => {});
      return still;
    }
    const go = el.attr("data-goto") ?? (tag === "a" ? el.attr("href") : undefined);
    if (go && !go.startsWith("#")) return this.goto(abs(go), timeoutMs);
    const type = (el.attr("type") ?? "").toLowerCase();
    const form = el.closest("form");
    if (form.length && (type === "submit" || type === "image" || (tag === "button" && !type))) {
      const method = (form.attr("method") ?? "get").toUpperCase();
      const action = abs(form.attr("action") ?? this.url);
      // The real browser's in-page hook stops a form before anything is requested; here the request is what gets cancelled.
      this.stopped.push(`form ${method.toLowerCase()} ${action}`);
      if (method === "GET") this.o.policy.note("FORM GET", action, "form");
      else await this.read(method, action, "form", timeoutMs).then((r) => r?.body?.cancel()).catch(() => {});
      return still;
    }
    return still;
  }

  async snapshot(): Promise<RawPage> {
    const $ = this.$;
    const hidden = (el: El) =>
      el.is("[hidden]") || el.closest("[hidden]").length > 0 || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(el.attr("style") ?? "") || (el.attr("type") ?? "").toLowerCase() === "hidden";
    const hintOf = (el: El) => {
      let out = "";
      let n = el;
      for (let i = 0; i < 4 && n.length; i++, n = n.parent() as El) {
        const attrs = (n.get(0) as { attribs?: Record<string, string> } | undefined)?.attribs ?? {};
        out += ` ${attrs.id ?? ""} ${attrs.class ?? ""} ${attrs.role ?? ""} ${Object.keys(attrs).filter((k) => k.startsWith("data-")).join(" ")}`;
      }
      if (el.attr("onclick") != null) out += " onclick";
      return out.toLowerCase().replace(/\s+/g, " ").slice(0, 400);
    };
    const labelOf = (el: El) => clean(el.text()) || clean(el.attr("aria-label")) || clean(el.attr("value")) || clean(el.attr("title")) || clean(el.find("img[alt]").attr("alt"));
    const fieldLabel = (el: El) => {
      const id = el.attr("id");
      const byFor = id ? clean($(`label[for="${id}"]`).first().text()) : "";
      return byFor || clean(el.closest("label").text()) || clean(el.attr("aria-label")) || clean(el.attr("placeholder"));
    };
    const typeOf = (el: El) => {
      const tag = (el.prop("tagName") ?? "").toLowerCase();
      return tag === "textarea" ? "textarea" : tag === "select" ? "select" : (el.attr("type") ?? "text").toLowerCase();
    };
    const fieldOf = (el: El): RawField => {
      const f: RawField = { type: typeOf(el), name: (el.attr("name") ?? "").slice(0, 60), label: fieldLabel(el).slice(0, 80) };
      if (typeOf(el) === "select") f.options = el.find("option").toArray().slice(0, 15).map((o) => clean($(o).text()).slice(0, 60)).filter(Boolean);
      return f;
    };
    // the heading a form sits under: its own legend or heading, else the nearest heading above it
    const headingOf = (f: El): string => {
      const own = f.find("legend, h1, h2, h3, h4").first();
      if (own.length) return clean(own.text()).slice(0, 120);
      let n = f;
      for (let up = 0; up < 4 && n.length; up++, n = n.parent() as El) {
        const above = n.prevAll("h1, h2, h3, h4").first();
        if (above.length) return clean(above.text()).slice(0, 120);
      }
      return clean(f.attr("aria-label")).slice(0, 120);
    };
    const isField = (el: El) => !NOT_FIELDS.has(typeOf(el)) && !hidden(el) && !el.closest('[aria-hidden="true"]').length;
    const each = (sel: string) => $(sel).toArray().map((n) => $(n));

    const formNodes = $("form").toArray();
    const forms: RawForm[] = formNodes.map((n, index) => {
      const f = $(n);
      const sub = f.find("button[type=submit], input[type=submit], button:not([type])").first();
      return {
        index, frame: 0, method: (f.attr("method") ?? "get").toLowerCase(), action: f.attr("action") ? new URL(f.attr("action")!, this.url).toString() : null,
        fields: f.find("input, textarea, select").toArray().map((x) => $(x)).filter(isField).map(fieldOf),
        submitLabel: sub.length ? labelOf(sub).slice(0, 80) : "", text: clean(f.text()).slice(0, 400), hint: hintOf(f) + (f.attr("role") === "search" ? " search" : ""),
        heading: headingOf(f),
      };
    });
    const looseFields = each("input, textarea, select").filter((el) => !el.closest("form").length && isField(el)).map(fieldOf);

    const elements: RawElement[] = [];
    let k = 0;
    const sel = "a[href], button, summary, input[type=button], input[type=submit], input[type=image], input[type=reset], input[type=radio], input[type=checkbox],"
      + " [role=button], [role=link], [role=tab], [role=menuitem], [role=gridcell], [onclick], [data-goto], [data-post], option";
    for (const el of each(sel)) {
      const tag = (el.prop("tagName") ?? "").toLowerCase();
      if (tag !== "option" && hidden(el)) continue;
      const ref = `f0:${k++}`;
      el.attr("data-ita-ref", ref);
      const form = el.closest("form");
      let type: string | null = el.attr("type") ?? null;
      if (tag === "button" && !type && form.length) type = "submit";
      const href = tag === "a" && el.attr("href") ? (() => { try { return new URL(el.attr("href")!, this.url).toString(); } catch { return null; } })() : null;
      const isChoice = tag === "input" && (type === "radio" || type === "checkbox");
      elements.push({
        ref, frame: 0, tag, type: type ? type.toLowerCase() : null, role: el.attr("role") ?? null,
        text: (isChoice ? fieldLabel(el) || clean(el.attr("value")) : labelOf(el)).slice(0, 120),
        href, download: tag === "a" && el.attr("download") != null,
        disabled: el.attr("disabled") != null || el.attr("aria-disabled") === "true", visible: true,
        formIndex: form.length ? formNodes.indexOf(form.get(0) as never) : null,
        // an element the page's script acts on has a click handler in a real browser
        hint: hintOf(el) + (el.attr("data-goto") != null || el.attr("data-post") != null ? " onclick" : ""),
      });
    }

    let cells = 0;
    let inPatientForm = false;
    for (const box of each('[class*="calendar" i], [class*="datepicker" i], [class*="date-picker" i], [role=grid], table')) {
      const n = box.find("td, button, a, [role=gridcell], div, span").toArray().filter((c) => $(c).children().length === 0 && /^([1-9]|[12]\d|3[01])$/.test(clean($(c).text()))).length;
      if (n >= 14 && n > cells) {
        cells = n;
        const f = box.closest("form");
        inPatientForm = f.length > 0 && f.find("input[type=text], input[type=email], input[type=tel], input:not([type]), textarea").length >= 2;
      }
    }
    const parsed = parsePage(this.url, this.html);
    return {
      url: this.url, title: parsed.title, status: this.status, text: parsed.text.slice(0, TEXT_KEPT), h1: clean(parsed.h1[0]).slice(0, 200),
      elements, forms, looseFields, calendar: { cells, inPatientForm },
      embeds: each("script[src], iframe[src]").map((e) => e.attr("src") ?? "").join(" ").toLowerCase().slice(0, 4000),
      stoppedInPage: [...this.stopped],
    };
  }

  async screenshot(): Promise<Buffer | null> {
    return TINY_JPEG;
  }

  async close(): Promise<void> {}
}

/** The scriptless browser the tests drive the runner with. */
export const lightBrowser: BrowserFactory = async (o) => new LightSession(o);
