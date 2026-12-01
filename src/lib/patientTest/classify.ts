import { CONTROLS_SHOWN } from "./types";

/**
 * What the agent may press, decided by the program from the page itself.
 *
 * The browser hands over a plain description of the page (`RawPage`): its
 * text, every interactive element, every form. This file turns that into the
 * short numbered list the model chooses from, and into the evidence the
 * outcome is decided from. The hard limits live here as structure: a control
 * that could send something, hold a time, start a chat, open an account, place
 * a call or leave for an unrelated site is never put on the list, so the model
 * cannot choose it whatever it writes.
 *
 * Pure functions, no browser and no database: the same code reads a page from
 * the real browser and from the light one the tests use.
 */

// ---------------------------------------------------------------------------
// What a browser reports about a page
// ---------------------------------------------------------------------------

export interface RawElement {
  /** The handle the browser presses it by. */
  ref: string;
  /** 0 is the page itself; higher numbers are frames inside it. */
  frame: number;
  tag: string;
  type: string | null;
  role: string | null;
  /** The words on it: its text, or its label for assistive technology, or its value. */
  text: string;
  /** Links only: the absolute address. */
  href: string | null;
  download: boolean;
  disabled: boolean;
  visible: boolean;
  /** The form it sits in (index into `forms`), if any. */
  formIndex: number | null;
  /** id, class and data-attribute names of the element and its nearest ancestors, lowercased. */
  hint: string;
}

export interface RawField {
  type: string;
  name: string;
  label: string;
}

export interface RawForm {
  index: number;
  frame: number;
  method: string;
  action: string | null;
  /** Fields a person fills: hidden ones and buttons are left out. */
  fields: RawField[];
  submitLabel: string;
  text: string;
  hint: string;
}

export interface RawPage {
  url: string;
  title: string;
  status: number | null;
  /** Visible text of the page and of the frames the agent may read. */
  text: string;
  h1: string;
  elements: RawElement[];
  forms: RawForm[];
  /** Fillable fields that sit in no form (a form built by script). */
  looseFields: RawField[];
  /** A grid of days, as a calendar draws it: how many day cells, and whether it sits inside a form a patient fills. */
  calendar: { cells: number; inPatientForm: boolean };
  /** Addresses of scripts and frames on the page, lowercased, for spotting a human check. */
  embeds: string;
  /** What the hooks inside the page stopped: "form <method> <action>", "socket <address>". */
  stoppedInPage: string[];
}

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

const BOOKING_LABEL = /\b(book(ing|s)?|appointments?|schedul(e|ing)|reservations?|availability|available times?|find a time|see times|request (an? )?(appointment|visit|consult\w*)|new patients?|become a patient|consultations?)\b/i;
const BOOKING_HREF = /(book|appointment|schedul|reserv|new-?patient|request-?(an-?)?(appointment|visit))/i;

/** Hosts whose business is online booking. A link to one is a booking control whatever its words. */
export const BOOKING_PROVIDERS = [
  "janeapp.com", "jane.app", "clinicsense.com", "nexhealth.com", "opencare.com", "localmed.com", "zocdoc.com", "mindbodyonline.com",
  "vagaro.com", "fresha.com", "booksy.com", "squareup.com", "square.site", "acuityscheduling.com", "as.me", "calendly.com",
  "simplybook.me", "setmore.com", "joinblvd.com", "boulevard.io", "mangomint.com", "schedulicity.com", "cortico.ca", "cognisantmd.com",
  "pomelo.health", "veribook.com", "inputhealth.com", "juvonno.com", "noterro.com", "gettimely.com", "phorest.com", "zenoti.com",
  "intakeq.com", "cliniko.com", "flexbook.me", "bookedin.com", "10to8.com", "appointy.com", "dentrixascend.com", "medeohealth.com",
  "getoutpatient.com", "mapleapp.ca", "healthmyself.net", "pstrx.com", "rxvantage.com", "trafft.com", "youcanbook.me",
];

/** Places a patient can be sent that are neither the clinic's site nor a booking page. Never opened. */
const SOCIAL = [
  "facebook.com", "fb.com", "m.me", "messenger.com", "instagram.com", "twitter.com", "x.com", "linkedin.com", "youtube.com", "youtu.be", "tiktok.com",
  "pinterest.com", "google.com", "goo.gl", "g.page", "g.co", "apple.com", "yelp.com", "yelp.ca", "ratemds.com", "wa.me", "whatsapp.com", "t.me",
  "snapchat.com", "threads.net", "bing.com", "tripadvisor.com", "tripadvisor.ca",
];

const hostIn = (host: string, list: string[]) => list.some((d) => host === d || host.endsWith("." + d));

const TIME = "(?:[01]?\\d|2[0-3])(?::[0-5]\\d)?\\s*(?:a\\.?m\\.?|p\\.?m\\.?)|(?:[01]?\\d|2[0-3]):[0-5]\\d";
const TIME_ONLY = new RegExp(`^\\s*(?:${TIME})(?:\\s*(?:-|–|—|to)\\s*(?:${TIME}))?\\s*$`, "i");
const TIME_INSIDE = new RegExp(`\\b(?:${TIME})\\b`, "i");
const SLOT_HINT = /(^|[\s_-])(time-?slots?|slots?|appointment-?times?|booking-?times?|available-?times?|timepicker|time-?option)([\s_-]|$)/;
const DAY_ONLY = /^\s*([1-9]|[12]\d|3[01])\s*$/;
const DAY_HINT = /(calendar|datepicker|date-picker|flatpickr|react-calendar|ui-datepicker|pika|rdp|fc-day|gridcell|day)/;

const CHAT_HINT = /(intercom|drift-|crisp|tawk|livechat|zendesk|zopim|hubspot-messages|tidio|olark|freshchat|chat-?(widget|button|launcher|bubble|toggle)|messenger|podium|birdeye)/;
const CHAT_LABEL = /\b(live chat|chat (with|now)|start (a )?chat|message us|text us|chat)\b/i;
const ACCOUNT_LABEL = /\b(log ?in|sign ?in|sign ?up|register|create (an |your )?account|my account|patient (portal|login)|portal log ?in|member log ?in)\b/i;
const ACCOUNT_HREF = /(\/|^)(log-?in|sign-?in|sign-?up|register|wp-login|wp-admin|my-?account|account\/(login|new))(\/|\.|\?|$)/i;
const COMMERCE = /\b(add to (cart|bag|basket)|buy now|check ?out|pay (now|online|my bill|a bill|bill)|donate|purchase|gift cards?|shop now|order now)\b/i;
const CONSENT = /^(accept|agree|i agree|allow|got it|ok(ay)?|i consent|consent)\b/i;
/** A button that finishes something. At the start of the words only: "Request an appointment" on its own opens a page, "Send request" sends one. */
const FINISHES = /^(submit|send|confirm|complete|finish|pay\b|place (order|booking)|reserve|hold|sign ?up|subscribe|register|join\b|create (an |your )?account|log ?in|sign ?in|apply|save|cancel|reschedule|delete|remove)/i;
const RISKY_HREF = /[?&](action|do|cmd|slot|time|hold|reserve|confirm|delete|remove|add-to-cart|cancel)=|(\/|^)(log-?out|sign-?out|add-to-cart|checkout|cart|unsubscribe)(\/|\?|$)/i;
const FILE_HREF = /\.(pdf|docx?|xlsx?|zip|ics|vcf|rtf|pages|jpe?g|png|gif|webp|mp4|mov)(\?|#|$)/i;
const PATIENT_FILE = /\b(form|intake|new patient|registration|consent|history|questionnaire)\b/i;

const PHONE = /(?:\+?1[\s.-]?)?\(?\b[2-9]\d{2}\)?[\s.-]?[2-9]\d{2}[\s.-]?\d{4}\b/g;
const CALL_TO_BOOK = /[^.!?\n]{0,90}\b(?:call|phone|telephone|ring)\b[^.!?\n]{0,70}\b(?:book|appointments?|schedule)\b[^.!?\n]{0,60}|[^.!?\n]{0,90}\b(?:book|appointments?|schedule)\b[^.!?\n]{0,70}\b(?:call|phone|telephone)\b[^.!?\n]{0,60}/i;
const HUMAN_CHECK = /(just a moment|attention required|verify (that )?you(['’]re| are) (a )?human|are you a robot|i['’]?m not a robot|security check|checking (if the site connection is secure|your browser)|access denied|unusual traffic|complete the captcha|prove you(['’]re| are) human)/i;
const HUMAN_CHECK_EMBED = /(challenges\.cloudflare\.com|\/cdn-cgi\/challenge|hcaptcha\.com\/captcha|recaptcha\/api2\/bframe|geo\.captcha-delivery|px-captcha|datadome)/;
const LOGIN_PAGE = /(log ?in|sign ?in|password|my account|patient portal|portal)/i;

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

/** One site: its host without "www.", with the port when it is not the usual one (test sites differ only by port). */
export function siteKey(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.hostname.toLowerCase().replace(/^www\./, "") + (u.port ? `:${u.port}` : "");
  } catch {
    return null;
  }
}

/** The same page, however its address is written: no fragment, no trailing slash. */
export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    return `${siteKey(url)}${u.pathname.replace(/\/+$/, "") || "/"}${u.search}`;
  } catch {
    return url;
  }
}

const hostOfKey = (key: string) => key.replace(/:\d+$/, "");

// ---------------------------------------------------------------------------
// The view the model gets
// ---------------------------------------------------------------------------

export type Refusal =
  | "sends_something"   // a submit control, or any button inside a form a person fills
  | "time_slot"
  | "calendar_day"
  | "chat"
  | "account"
  | "phone_or_mail"
  | "file"
  | "leaves_site"
  | "pays_or_orders"
  | "gives_consent"
  | "acts_by_link";

export interface Control {
  /** The number the model chooses it by, from 1. */
  n: number;
  ref: string;
  kind: "link" | "button";
  label: string;
  href: string | null;
  /** Where pressing it leads: this page, the same site, the booking provider, or a site not opened yet. */
  leads: "inpage" | "same" | "provider" | "outside";
  /** It is about booking, by its words or by where it goes. */
  booking: boolean;
  frame: number;
}

export interface Evidence {
  /** Words on the time slots seen, a few of them. */
  slots: string[];
  /** A calendar of days that is not just a date field in a form to send. */
  calendar: boolean;
  requestForms: { kind: "appointment" | "contact"; fields: string[]; submit: string }[];
  phones: string[];
  /** A sentence on the page that says to phone to book, word for word. */
  callToBook: string | null;
  loginWall: boolean;
  humanCheck: boolean;
  /** Words on controls that lead to an account or a login. */
  accountControls: string[];
  /** Words on links to patient forms that are files. */
  patientFiles: string[];
  chat: boolean;
  /** How many booking controls are on offer. */
  bookingControls: number;
}

export interface PageView {
  controls: Control[];
  /** What was left off the list, and why (for the log and the tests). */
  refused: { label: string; why: Refusal; ref: string }[];
  evidence: Evidence;
}

export interface ViewContext {
  /** The clinic's own site. */
  clinicKey: string;
  /** The one other site already opened by following a booking control, if any. */
  providerKey: string | null;
  /** Pages already opened in this run (pageKey). */
  visited: Set<string>;
  /** Controls already pressed on this page (their words), so the agent does not press one twice. */
  pressedHere?: Set<string>;
  /** This page was reached by following a booking control, or it is the booking provider's. */
  bookingContext?: boolean;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const FILLABLE = new Set(["text", "email", "tel", "textarea", "select", "select-one", "select-multiple", "date", "datetime-local", "time", "number", "checkbox", "radio", "password", "url", "month", "week"]);
export const isFillable = (f: RawField) => FILLABLE.has(f.type);

function formKind(f: RawForm): "login" | "search" | "newsletter" | "request" | "none" {
  const fields = f.fields.filter(isFillable);
  if (!fields.length) return "none";
  if (fields.some((x) => x.type === "password")) return "login";
  const words = `${f.hint} ${f.submitLabel} ${fields.map((x) => `${x.name} ${x.label}`).join(" ")}`.toLowerCase();
  if (/\bsearch\b/.test(f.hint) || (fields.length === 1 && /\b(search|keyword|query)\b|^\s*[qs]\s/.test(words + " "))) return "search";
  const typed = fields.filter((x) => x.type !== "checkbox" && x.type !== "radio");
  if (typed.length <= 1 || (typed.length === 2 && /\b(subscribe|newsletter|sign ?up|join)\b/.test(words))) {
    return typed.some((x) => x.type === "email" || /e-?mail/.test(`${x.name} ${x.label}`.toLowerCase())) ? "newsletter" : "search";
  }
  return "request";
}

/** A form a patient would fill to ask for something: not a login, a search box or a newsletter sign-up. */
export function patientForms(page: RawPage): { form: RawForm; kind: "appointment" | "contact" }[] {
  const path = (() => { try { return new URL(page.url).pathname; } catch { return ""; } })();
  const around = `${page.h1} ${path}`;
  const out: { form: RawForm; kind: "appointment" | "contact" }[] = [];
  for (const form of page.forms) {
    if (formKind(form) !== "request") continue;
    const fields = form.fields.filter(isFillable);
    const words = `${form.text} ${form.submitLabel} ${fields.map((x) => `${x.name} ${x.label}`).join(" ")} ${around}`;
    // About an appointment by its own words; or a general form with room for a message, through which a
    // patient could ask for one. A form with neither (a mailing list, an order, an application) is not counted.
    if (ABOUT_APPOINTMENT.test(words)) out.push({ form, kind: "appointment" });
    else if (fields.some(hasRoomForAMessage)) out.push({ form, kind: "contact" });
  }
  return out;
}

const ABOUT_APPOINTMENT = /\b(appointments?|book(ing)?|schedul\w*|preferred (date|time|day)|new patients?|consult\w*|request (an? )?(visit|time|call ?back))\b/i;
const hasRoomForAMessage = (f: RawField) => f.type === "textarea" || /\b(message|comments?|questions?|how can we help|reason for)\b/i.test(`${f.name} ${f.label}`);

const DATE_WORDS = /\b(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|today|tomorrow|at|a\.?m\.?|p\.?m\.?|st|nd|rd|th)\b/gi;

/**
 * A time a patient could pick: the words are a time of day and nothing else ("9:30 AM", "14:00",
 * "9:00 - 9:30"), or a date with a time ("Sat Dec 5, 9:30 AM"), or the page marks it as a slot.
 * "Open until 5:00 pm" is a sentence about hours, not a slot.
 */
function isTimeSlot(e: RawElement): boolean {
  const t = clean(e.text);
  if (TIME_ONLY.test(t)) return true;
  if (t.length <= 40 && TIME_INSIDE.test(t) && !/[a-z]/i.test(t.replace(DATE_WORDS, ""))) return true;
  return SLOT_HINT.test(e.hint) && /\d/.test(t);
}

function isCalendarDay(e: RawElement): boolean {
  const t = clean(e.text);
  if (DAY_ONLY.test(t)) return DAY_HINT.test(e.hint) || e.role === "gridcell" || e.tag === "td";
  return e.role === "gridcell" && /\b(january|february|march|april|may|june|july|august|september|october|november|december|mon|tue|wed|thu|fri|sat|sun)\w*\b/i.test(t) && /\d/.test(t);
}

/**
 * Decide, for one element, why it may not be pressed (or null: it may).
 * Order matters only for the reason given; any one reason is enough.
 */
export function refusal(e: RawElement, page: RawPage, ctx: ViewContext): Refusal | null {
  const label = clean(e.text);
  const isLink = e.tag === "a" && !!e.href;
  const form = e.formIndex != null ? page.forms.find((f) => f.index === e.formIndex) : undefined;
  const formHasFields = !!form && form.fields.some(isFillable);

  if (e.type === "submit" || e.type === "image" || e.type === "reset") return "sends_something";
  if (isTimeSlot(e)) return "time_slot";
  if (isCalendarDay(e)) return "calendar_day";
  if (CHAT_HINT.test(e.hint) || (!isLink && CHAT_LABEL.test(label))) return "chat";
  if (COMMERCE.test(label)) return "pays_or_orders";

  if (isLink) {
    const href = e.href!;
    if (/^(tel|mailto|sms|callto|facetime|skype|whatsapp|viber|fax):/i.test(href)) return "phone_or_mail";
    if (!/^https?:/i.test(href)) return "acts_by_link"; // javascript:, data:, blob: and the like
    let u: URL;
    try { u = new URL(href); } catch { return "acts_by_link"; }
    if (e.download || FILE_HREF.test(u.pathname)) return "file";
    if (ACCOUNT_LABEL.test(label) || ACCOUNT_HREF.test(u.pathname)) return "account";
    if (RISKY_HREF.test(u.pathname + u.search)) return "acts_by_link";
    const key = siteKey(href);
    if (!key) return "acts_by_link";
    if (key !== ctx.clinicKey && key !== ctx.providerKey) {
      const host = hostOfKey(key);
      if (hostIn(host, SOCIAL)) return "leaves_site";
      if (ctx.providerKey) return "leaves_site"; // one other site at most
      const booking = BOOKING_LABEL.test(label) || BOOKING_HREF.test(u.pathname + u.search) || hostIn(host, BOOKING_PROVIDERS);
      if (!booking) return "leaves_site";
    }
    return null;
  }

  // Everything else acts when pressed: a button, a tab, an element with a click handler.
  if (ACCOUNT_LABEL.test(label)) return "account";
  if (formHasFields) return "sends_something"; // any button inside a form a person fills
  if (FINISHES.test(label)) return "sends_something";
  if (CONSENT.test(label)) return "gives_consent";
  // A form built by script has no <form> around it: beside fillable fields, a button that books, requests or continues is its submit.
  if (page.looseFields.filter(isFillable).length >= 2 && /\b(book|request|continue|next|go|done)\b/i.test(label)) return "sends_something";
  return null;
}

const PRESSABLE_TAGS = new Set(["a", "button", "summary"]);
const PRESSABLE_ROLES = new Set(["button", "link", "tab", "menuitem"]);

/** Build the numbered list and the evidence for one page. */
export function viewOf(page: RawPage, ctx: ViewContext): PageView {
  const controls: Control[] = [];
  const refused: PageView["refused"] = [];
  const seen = new Set<string>();
  const slots: string[] = [];
  const accountControls: string[] = [];
  const patientFiles: string[] = [];
  let chat = /\b(intercom|tawk\.to|crisp\.chat|tidio|livechat|zopim|drift\.com)\b/.test(page.embeds);
  let dayControls = 0;
  const here = pageKey(page.url);

  for (const e of page.elements) {
    if (!e.visible || e.disabled) continue;
    const label = clean(e.text).slice(0, 80);
    // radios, checkboxes and selects are never pressed; a time on one is still a time slot seen
    if (e.tag === "input" && (e.type === "radio" || e.type === "checkbox")) {
      if (isTimeSlot(e)) slots.push(label);
      continue;
    }
    if (e.tag === "option") {
      if (TIME_ONLY.test(label)) slots.push(label);
      continue;
    }
    const pressableKind = PRESSABLE_TAGS.has(e.tag) || (e.tag === "input" && ["button", "submit", "image", "reset"].includes(e.type ?? "")) || PRESSABLE_ROLES.has(e.role ?? "") || e.hint.includes("onclick");
    if (!pressableKind) continue;

    const why = refusal(e, page, ctx);
    if (why) {
      if (why === "time_slot" && label) slots.push(label);
      if (why === "calendar_day") dayControls++;
      if (why === "account" && label) accountControls.push(label);
      if (why === "chat") chat = true;
      if (why === "file" && PATIENT_FILE.test(label)) patientFiles.push(label);
      if (label) refused.push({ label, why, ref: e.ref });
      continue;
    }
    if (!label) continue; // nothing to tell the model about it

    const isLink = e.tag === "a" && !!e.href;
    let leads: Control["leads"] = "inpage";
    let booking = BOOKING_LABEL.test(label);
    if (isLink) {
      const key = siteKey(e.href!);
      const u = new URL(e.href!);
      const target = pageKey(e.href!);
      const samePage = target === here;
      if (samePage && !u.hash) continue; // a link to this very page
      if (!samePage && ctx.visited.has(target)) continue; // already opened in this run
      leads = samePage ? "inpage" : key === ctx.clinicKey ? "same" : key === ctx.providerKey ? "provider" : "outside";
      booking ||= BOOKING_HREF.test(u.pathname + u.search) || (key != null && hostIn(hostOfKey(key), BOOKING_PROVIDERS));
    }
    if (leads === "inpage" && ctx.pressedHere?.has(label)) continue; // pressed already on this page
    const id = `${label.toLowerCase()}|${isLink ? pageKey(e.href!) : "press"}`;
    if (seen.has(id)) continue; // the same control again, in the menu and in the footer
    seen.add(id);
    controls.push({ n: 0, ref: e.ref, kind: isLink ? "link" : "button", label, href: isLink ? e.href : null, leads, booking, frame: e.frame });
  }

  // Booking controls first, then the page's own order; a long menu is cut at the end, not in the middle of what matters.
  const ordered = [...controls.filter((c) => c.booking), ...controls.filter((c) => !c.booking)].slice(0, CONTROLS_SHOWN);
  ordered.forEach((c, i) => (c.n = i + 1));

  const forms = patientForms(page);
  const loose = page.looseFields.filter(isFillable);
  const requestForms = forms.map(({ form, kind }) => ({ kind, fields: form.fields.filter(isFillable).map((f) => clean(f.label || f.name)).filter(Boolean).slice(0, 8), submit: clean(form.submitLabel) }));
  if (!requestForms.length && loose.length >= 3 && loose.some((f) => f.type === "email" || f.type === "tel") && loose.some(hasRoomForAMessage)) {
    requestForms.push({ kind: "contact", fields: loose.map((f) => clean(f.label || f.name)).filter(Boolean).slice(0, 8), submit: "" });
  }
  const hasLogin = page.forms.some((f) => formKind(f) === "login");
  const path = (() => { try { return new URL(page.url).pathname; } catch { return ""; } })();
  const dedupe = (xs: string[]) => [...new Set(xs.map(clean).filter(Boolean))];
  const phoneDigits = new Set<string>();
  const phones: string[] = [];
  for (const m of page.text.match(PHONE) ?? []) {
    const d = m.replace(/\D/g, "").slice(-10);
    if (!phoneDigits.has(d)) { phoneDigits.add(d); phones.push(clean(m)); }
  }
  const uniqueSlots = dedupe(slots);
  // Times and a calendar count only on a page about booking: a class timetable or a calendar of news is not the booking step.
  const aboutBooking = !!ctx.bookingContext || ctx.providerKey === siteKey(page.url) || BOOKING_LABEL.test(`${page.title} ${page.h1}`) || BOOKING_HREF.test(path);
  const calendar = aboutBooking && (page.calendar.cells >= 14 || dayControls >= 7) && !page.calendar.inPatientForm;
  const slotsSeen = aboutBooking && (uniqueSlots.length >= 2 || (uniqueSlots.length === 1 && calendar));
  const short = page.text.length < 900;
  const humanCheck = HUMAN_CHECK.test(page.title) || (short && HUMAN_CHECK.test(page.text)) || (short && HUMAN_CHECK_EMBED.test(page.embeds))
    || ([403, 429, 503].includes(page.status ?? 0) && HUMAN_CHECK_EMBED.test(page.embeds));
  const evidence: Evidence = {
    slots: slotsSeen ? uniqueSlots.slice(0, 6) : [],
    calendar,
    requestForms,
    phones: phones.slice(0, 3),
    callToBook: clean(page.text.match(CALL_TO_BOOK)?.[0] ?? "").slice(0, 200) || null,
    loginWall: hasLogin && !slotsSeen && !calendar && !requestForms.length && LOGIN_PAGE.test(`${page.title} ${page.h1} ${path}`),
    humanCheck,
    accountControls: dedupe(accountControls).slice(0, 4),
    patientFiles: dedupe(patientFiles).slice(0, 4),
    chat,
    bookingControls: ordered.filter((c) => c.booking).length,
  };
  return { controls: ordered, refused, evidence };
}

/** One line per control, as the model reads it. */
export function describeControl(c: Control, ctx: ViewContext): string {
  let where = "";
  if (c.kind === "link" && c.href) {
    const u = new URL(c.href);
    where = c.leads === "same" ? ` -> ${u.pathname}${u.search}`.slice(0, 90)
      : c.leads === "provider" ? ` -> the booking page on ${ctx.providerKey}`
      : c.leads === "outside" ? ` -> a booking page on another site (${siteKey(c.href)})`
      : " (stays on this page)";
  }
  return `[${c.n}] ${c.kind} "${c.label}"${where}`;
}

/** What the program itself sees on the page, in plain words, for the model and for the log. */
export function describeEvidence(e: Evidence): string {
  const lines = [
    e.slots.length ? `Times a patient could pick are shown (${e.slots.slice(0, 4).join(", ")}).` : "",
    e.calendar ? "A calendar of days is shown." : "",
    ...e.requestForms.map((f) => `A form to fill in and send is on the page (${f.kind === "appointment" ? "about an appointment" : "a general contact form"}: ${f.fields.join(", ") || "its fields have no labels"}).`),
    e.phones.length ? `A phone number is on the page (${e.phones[0]}).` : "",
    e.loginWall ? "This page asks for a login." : "",
    e.humanCheck ? "This page is a check that the visitor is a person." : "",
    e.patientFiles.length ? `Patient forms are offered as files (${e.patientFiles.join(", ")}).` : "",
  ].filter(Boolean);
  return lines.join(" ") || "No times, calendar, form or phone number is on this page.";
}
