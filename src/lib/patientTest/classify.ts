import { CONTROLS_SHOWN } from "./types";

/**
 * What the agent may press, decided by the program from the page itself.
 *
 * The browser hands over a plain description of the page (`RawPage`): its
 * text, every interactive element, every form. This file turns that into the
 * short numbered list the model chooses from, into the list of things every
 * run must check, and into the evidence the outcome is decided from. The hard
 * limits live here as structure: a control that could send something, hold a
 * time, start a chat, sign in or register, place a call or leave for an
 * unrelated site is never put on the list, so the model cannot choose it
 * whatever it writes.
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
  /** A list to choose from: the words of its choices (a "subject" list, a list of services). */
  options?: string[];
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
  /** The heading the form sits under: its own legend or heading, or the nearest one above it. */
  heading?: string;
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
  /** Addresses of scripts and frames on the page, lowercased, for spotting a bot check. */
  embeds: string;
  /** What the hooks inside the page stopped: "form <method> <action>", "socket <address>". */
  stoppedInPage: string[];
}

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** A control about booking, by the wider reading the agent uses to find its way. */
const BOOKING_LABEL = /\b(book(ing|s)?|appointments?|schedul(e|ing)|reservations?|availability|available times?|find a time|see times|request (an? )?(appointment|visit|consult\w*)|new patients?|become a patient|consultations?)\b/i;
const BOOKING_HREF = /(book|appointment|schedul|reserv|new-?patient|request-?(an-?)?(appointment|visit))/i;
/** The owner's five words: every link or button that mentions one of them must be checked before a run may say there is no way to book. */
const MUST_CHECK_LABEL = /\b(book\w*|appointments?|schedul\w*|request\w*|new[\s-]patients?)\b/i;
const CONTACT_LABEL = /\bcontact\b/i;
const CONTACT_HREF = /(\/|^)contact(-us)?(\/|\.|\?|$)/i;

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
/**
 * The patients' own door: a portal, "my account", "existing patients". The agent may open it and
 * look, nothing more (owner's decision of 30 November 2026): what it shows decides the outcome.
 */
const PORTAL_LABEL = /\b(patient (portal|log ?in|sign ?in|access)|(online |booking |client |member )?portal|my account|my appointments?|manage (my |your )?(appointments?|bookings?)|(existing|returning|current) patients?)\b/i;
/** A door for the people who work there. Never opened. */
const STAFF_LABEL = /\b(staff|admin\w*|employees?|team|providers?|doctors?|dentists?|physicians?|practitioners?|webmail|intranet|careers?)\b/i;
/** Signing in, signing up: never pressed, on any page. */
const LOGIN_LABEL = /\b(log ?in|sign ?in|sign ?up|register|create (an |your |my )?account|join now)\b/i;
const ACCOUNT_HREF = /(\/|^)(log-?in|sign-?in|sign-?up|register|wp-login|wp-admin|my-?account|account\/(login|new))(\/|\.|\?|$)/i;
const COMMERCE = /\b(add to (cart|bag|basket)|buy now|check ?out|pay (now|online|my bill|a bill|bill)|donate|purchase|gift cards?|shop now|order now)\b/i;
const CONSENT = /^(accept|agree|i agree|allow|got it|ok(ay)?|i consent|consent)\b/i;
/** A button that finishes something. At the start of the words only: "Request an appointment" on its own opens a page, "Send request" sends one. */
const FINISHES = /^(submit|send|confirm|complete|finish|pay\b|place (order|booking)|reserve|hold|sign ?up|subscribe|register|join\b|create (an |your )?account|log ?in|sign ?in|apply|save|cancel|reschedule|delete|remove)/i;
const RISKY_HREF = /[?&](action|do|cmd|slot|time|hold|reserve|confirm|delete|remove|add-to-cart|cancel)=|(\/|^)(log-?out|sign-?out|add-to-cart|checkout|cart|unsubscribe)(\/|\?|$)/i;
const FILE_HREF = /\.(pdf|docx?|xlsx?|zip|ics|vcf|rtf|pages|jpe?g|png|gif|webp|mp4|mov)(\?|#|$)/i;
const PATIENT_FILE = /\b(form|intake|new patient|registration|consent|history|questionnaire)\b/i;

const PHONE = /(?:\+?1[\s.-]?)?\(?\b[2-9]\d{2}\)?[\s.-]?[2-9]\d{2}[\s.-]?\d{4}\b/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g;
const CALL_TO_BOOK = /[^.!?\n]{0,90}\b(?:call|phone|telephone|ring)\b[^.!?\n]{0,70}\b(?:book|appointments?|schedule)\b[^.!?\n]{0,60}|[^.!?\n]{0,90}\b(?:book|appointments?|schedule)\b[^.!?\n]{0,70}\b(?:call|phone|telephone)\b[^.!?\n]{0,60}/i;
const BOT_CHECK = /(just a moment|attention required|verify (that )?you(['’]re| are) (a )?human|are you a robot|i['’]?m not a robot|security check|checking (if the site connection is secure|your browser)|access denied|unusual traffic|complete the captcha|prove you(['’]re| are) human)/i;
const BOT_CHECK_EMBED = /(challenges\.cloudflare\.com|\/cdn-cgi\/challenge|hcaptcha\.com\/captcha|recaptcha\/api2\/bframe|geo\.captcha-delivery|px-captcha|datadome)/;
const LOGIN_PAGE = /(log ?in|sign ?in|password|my account|patient portal|portal)/i;

// A request form, as the owner defined it (30 November 2026): it names appointments or booking in
// its heading, a label, its button or a subject choice, or it asks for a date, a time or a service.
const NAMES_APPOINTMENT = /\b(appointments?|book(ing|ings)?|schedul\w*)\b/i;
const DATE_OR_TIME_FIELD = /\b(dates?|times?|day|when)\b/i;
const NOT_A_VISIT_DATE = /\b(birth|dob|born)\b/i;
const SERVICE_FIELD = /\b(services?|treatments?|procedures?|reason for (your |the )?(visit|appointment)|type of (visit|appointment)|practitioner|provider|doctor|dentist|hygienist|clinician)\b/i;
const ROOM_FOR_A_MESSAGE = /\b(message|comments?|questions?|how can we help|enquiry|inquiry)\b/i;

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
  | "account"           // signing in, signing up, a staff door
  | "phone_or_mail"
  | "file"
  | "leaves_site"
  | "pays_or_orders"
  | "gives_consent"
  | "acts_by_link";

export interface Control {
  /** The number the model chooses it by, from 1. 0: on the page, but past the end of the list the model is shown. */
  n: number;
  ref: string;
  kind: "link" | "button";
  label: string;
  href: string | null;
  /** Where pressing it leads: this page, the same site, the booking provider, or a site not opened yet. */
  leads: "inpage" | "same" | "provider" | "outside";
  /** It is about booking, by its words or by where it goes, or it is the patients' portal. */
  booking: boolean;
  /** It leads to the patients' portal: opened to look, never to sign in. */
  portal: boolean;
  /** Every run must check it before it may say there is no way to book, and why it is on that list. */
  must: "booking" | "contact" | "portal" | null;
  frame: number;
}

export interface FormSeen {
  fields: string[];
  submit: string;
  /** Request forms: what makes it one, in the owner's terms. */
  why?: "names an appointment or booking" | "asks for a date or a time" | "asks which service";
}

export interface Evidence {
  /** Words on the time slots seen, a few of them. */
  slots: string[];
  /** A calendar of days that is not just a date field in a form to send. */
  calendar: boolean;
  /** Forms to ask for an appointment: they name appointments or booking, or ask for a date, a time or a service. */
  requestForms: FormSeen[];
  /** General contact forms: a patient can write, but the form is not about an appointment. */
  contactForms: FormSeen[];
  phones: string[];
  emails: string[];
  /** A sentence on the page that says to phone to book, word for word. */
  callToBook: string | null;
  /** On the booking path, the page asks for a login and shows no booking. */
  loginWall: boolean;
  /** Controls whose own words tie a login to booking ("Log in to book"). They are never pressed. */
  loginToBook: string[];
  /** The page is nothing but a check that the visitor is a person. */
  botCheck: boolean;
  /** Words on sign-in and sign-up controls that were left alone. */
  accountControls: string[];
  /** Words on links to patient forms that are files. */
  patientFiles: string[];
  chat: boolean;
  /** How many booking controls are on the page. */
  bookingControls: number;
  /** Booking controls our rules leave off the list because of where they lead (social media, a second outside site). */
  refusedBooking: string[];
}

export interface PageView {
  /** The list the model chooses from: numbered, booking first, cut at CONTROLS_SHOWN. */
  controls: Control[];
  /** Every control on the page that may be pressed, the whole page (menu and footer included). */
  all: Control[];
  /** What was left off, and why (for the log and the tests). */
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
  /** This page was reached by following a booking control or the portal, or it is the booking provider's: it is on the booking path. */
  bookingContext?: boolean;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const FILLABLE = new Set(["text", "email", "tel", "textarea", "select", "select-one", "select-multiple", "date", "datetime-local", "time", "number", "checkbox", "radio", "password", "url", "month", "week"]);
export const isFillable = (f: RawField) => FILLABLE.has(f.type);

function formKind(f: RawForm): "login" | "search" | "newsletter" | "patient" | "none" {
  const fields = f.fields.filter(isFillable);
  if (!fields.length) return "none";
  if (fields.some((x) => x.type === "password")) return "login";
  const words = `${f.hint} ${f.submitLabel} ${fields.map((x) => `${x.name} ${x.label}`).join(" ")}`.toLowerCase();
  if (/\bsearch\b/.test(f.hint) || (fields.length === 1 && /\b(search|keyword|query)\b|^\s*[qs]\s/.test(words + " "))) return "search";
  const typed = fields.filter((x) => x.type !== "checkbox" && x.type !== "radio");
  if (typed.length <= 1 || (typed.length === 2 && /\b(subscribe|newsletter|sign ?up|join)\b/.test(words))) {
    return typed.some((x) => x.type === "email" || /e-?mail/.test(`${x.name} ${x.label}`.toLowerCase())) ? "newsletter" : "search";
  }
  return "patient";
}

const fieldWords = (f: RawField) => `${f.name} ${f.label}`;
const isDateOrTime = (f: RawField) =>
  !NOT_A_VISIT_DATE.test(fieldWords(f)) && (["date", "datetime-local", "time", "month", "week"].includes(f.type) || DATE_OR_TIME_FIELD.test(fieldWords(f).replace(/[_-]/g, " ")));
const isService = (f: RawField) => SERVICE_FIELD.test(fieldWords(f).replace(/[_-]/g, " "));
const hasRoomForAMessage = (f: RawField) => f.type === "textarea" || ROOM_FOR_A_MESSAGE.test(fieldWords(f));

/**
 * The forms a patient could fill, sorted the owner's way. A request form names appointments or
 * booking (its heading, a label, its button, a subject choice) or asks for a date, a time or a
 * service. A general contact form does not, and is counted apart. A login, a search box, a mailing
 * list or any other form is neither.
 */
export function patientForms(page: RawPage): { form: RawForm; kind: "request" | "contact"; why?: FormSeen["why"] }[] {
  const out: { form: RawForm; kind: "request" | "contact"; why?: FormSeen["why"] }[] = [];
  for (const form of page.forms) {
    if (formKind(form) !== "patient") continue;
    const fields = form.fields.filter(isFillable);
    const named = `${form.heading ?? ""} ${page.h1} ${form.submitLabel} ${fields.map((x) => `${fieldWords(x)} ${(x.options ?? []).join(" ")}`).join(" ")}`;
    if (NAMES_APPOINTMENT.test(named)) out.push({ form, kind: "request", why: "names an appointment or booking" });
    else if (fields.some(isDateOrTime)) out.push({ form, kind: "request", why: "asks for a date or a time" });
    else if (fields.some(isService)) out.push({ form, kind: "request", why: "asks which service" });
    else if (fields.some(hasRoomForAMessage) || CONTACT_LABEL.test(`${form.heading ?? ""} ${form.submitLabel}`)) out.push({ form, kind: "contact" });
  }
  return out;
}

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

/** The patients' portal, by its words: a door to look through, not a staff door. */
export function isPortal(label: string): boolean {
  return PORTAL_LABEL.test(label) && !STAFF_LABEL.test(label);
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
  const portal = isPortal(label);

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
    // The patients' portal may be opened, to look. Signing in, signing up and staff doors are left alone.
    if (!portal && (LOGIN_LABEL.test(label) || ACCOUNT_HREF.test(u.pathname) || (STAFF_LABEL.test(label) && PORTAL_LABEL.test(label)))) return "account";
    if (RISKY_HREF.test(u.pathname + u.search)) return "acts_by_link";
    const key = siteKey(href);
    if (!key) return "acts_by_link";
    if (key !== ctx.clinicKey && key !== ctx.providerKey) {
      const host = hostOfKey(key);
      if (hostIn(host, SOCIAL)) return "leaves_site";
      if (ctx.providerKey) return "leaves_site"; // one other site at most
      const booking = portal || BOOKING_LABEL.test(label) || BOOKING_HREF.test(u.pathname + u.search) || hostIn(host, BOOKING_PROVIDERS);
      if (!booking) return "leaves_site";
    }
    return null;
  }

  // Everything else acts when pressed: a button, a tab, an element with a click handler.
  if (formHasFields) return "sends_something"; // any button inside a form a person fills
  if (!portal && (LOGIN_LABEL.test(label) || (STAFF_LABEL.test(label) && PORTAL_LABEL.test(label)))) return "account";
  if (FINISHES.test(label)) return "sends_something";
  if (CONSENT.test(label)) return "gives_consent";
  // A form built by script has no <form> around it: beside fillable fields, a button that books, requests or continues is its submit.
  if (page.looseFields.filter(isFillable).length >= 2 && /\b(book|request|continue|next|go|done)\b/i.test(label)) return "sends_something";
  return null;
}

const PRESSABLE_TAGS = new Set(["a", "button", "summary"]);
const PRESSABLE_ROLES = new Set(["button", "link", "tab", "menuitem"]);

/** Build the numbered list, the whole-page list and the evidence for one page. */
export function viewOf(page: RawPage, ctx: ViewContext): PageView {
  const controls: Control[] = [];
  const refused: PageView["refused"] = [];
  const seen = new Set<string>();
  const slots: string[] = [];
  const accountControls: string[] = [];
  const loginToBook: string[] = [];
  const refusedBooking: string[] = [];
  const patientFiles: string[] = [];
  const emails: string[] = [];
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
      if (why === "account" && label) {
        accountControls.push(label);
        if (MUST_CHECK_LABEL.test(label) || BOOKING_LABEL.test(label)) loginToBook.push(label);
      }
      if (why === "chat") chat = true;
      if (why === "file" && PATIENT_FILE.test(label)) patientFiles.push(label);
      if (why === "leaves_site" && label && BOOKING_LABEL.test(label)) refusedBooking.push(label);
      if (why === "phone_or_mail" && /^mailto:/i.test(e.href ?? "")) emails.push((e.href ?? "").slice(7).split("?")[0]);
      if (label) refused.push({ label, why, ref: e.ref });
      continue;
    }
    if (!label) continue; // nothing to tell the model about it

    const isLink = e.tag === "a" && !!e.href;
    const portal = isPortal(label);
    let leads: Control["leads"] = "inpage";
    let booking = portal || BOOKING_LABEL.test(label);
    let contact = CONTACT_LABEL.test(label);
    if (isLink) {
      const key = siteKey(e.href!);
      const u = new URL(e.href!);
      const target = pageKey(e.href!);
      const samePage = target === here;
      if (samePage && !u.hash) continue; // a link to this very page
      if (!samePage && ctx.visited.has(target)) continue; // already opened in this run
      leads = samePage ? "inpage" : key === ctx.clinicKey ? "same" : key === ctx.providerKey ? "provider" : "outside";
      booking ||= BOOKING_HREF.test(u.pathname + u.search) || (key != null && hostIn(hostOfKey(key), BOOKING_PROVIDERS));
      contact ||= leads === "same" && CONTACT_HREF.test(u.pathname);
    }
    if (leads === "inpage" && ctx.pressedHere?.has(label)) continue; // pressed already on this page
    const id = `${label.toLowerCase()}|${isLink ? pageKey(e.href!) : "press"}`;
    if (seen.has(id)) continue; // the same control again, in the menu and in the footer
    seen.add(id);
    const must: Control["must"] = portal ? "portal" : booking || MUST_CHECK_LABEL.test(label) ? "booking" : contact && leads !== "inpage" ? "contact" : null;
    controls.push({ n: 0, ref: e.ref, kind: isLink ? "link" : "button", label, href: isLink ? e.href : null, leads, booking, portal, must, frame: e.frame });
  }

  // Booking controls first, then the page's own order; a long menu is cut at the end, not in the middle of what matters.
  const all = [...controls.filter((c) => c.booking), ...controls.filter((c) => !c.booking)];
  const ordered = all.slice(0, CONTROLS_SHOWN);
  ordered.forEach((c, i) => (c.n = i + 1));

  const forms = patientForms(page);
  const fieldNames = (form: RawForm) => form.fields.filter(isFillable).map((f) => clean(f.label || f.name)).filter(Boolean).slice(0, 8);
  const requestForms: FormSeen[] = forms.filter((f) => f.kind === "request").map(({ form, why }) => ({ fields: fieldNames(form), submit: clean(form.submitLabel), why }));
  const contactForms: FormSeen[] = forms.filter((f) => f.kind === "contact").map(({ form }) => ({ fields: fieldNames(form), submit: clean(form.submitLabel) }));
  // A form built by script, with no <form> around it: counted by the same rules, from its loose fields.
  const loose = page.looseFields.filter(isFillable);
  if (!requestForms.length && !contactForms.length && loose.length >= 3 && loose.some((f) => f.type === "email" || f.type === "tel")) {
    const seenLoose: FormSeen = { fields: loose.map((f) => clean(f.label || f.name)).filter(Boolean).slice(0, 8), submit: "" };
    const named = `${page.h1} ${loose.map((x) => `${fieldWords(x)} ${(x.options ?? []).join(" ")}`).join(" ")}`;
    if (NAMES_APPOINTMENT.test(named)) requestForms.push({ ...seenLoose, why: "names an appointment or booking" });
    else if (loose.some(isDateOrTime)) requestForms.push({ ...seenLoose, why: "asks for a date or a time" });
    else if (loose.some(isService)) requestForms.push({ ...seenLoose, why: "asks which service" });
    else if (loose.some(hasRoomForAMessage)) contactForms.push(seenLoose);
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
  for (const m of page.text.match(EMAIL) ?? []) emails.push(m);
  const uniqueSlots = dedupe(slots);
  const onProvider = ctx.providerKey === siteKey(page.url);
  // Times and a calendar count only on a page about booking: a class timetable or a calendar of news is not the booking step.
  const aboutBooking = !!ctx.bookingContext || onProvider || BOOKING_LABEL.test(`${page.title} ${page.h1}`) || BOOKING_HREF.test(path);
  const calendar = aboutBooking && (page.calendar.cells >= 14 || dayControls >= 7) && !page.calendar.inPatientForm;
  const slotsSeen = aboutBooking && (uniqueSlots.length >= 2 || (uniqueSlots.length === 1 && calendar));
  const showsBooking = slotsSeen || calendar || requestForms.length > 0;
  const short = page.text.length < 900;
  const blockedStatus = [403, 429, 503].includes(page.status ?? 0);
  // A bot check is a page that is nothing but the check. A CAPTCHA beside a form or a calendar only guards
  // the last step, and the agent stops before that step anyway: it is not counted.
  // (A CAPTCHA widget loads its files on ordinary pages too, so those files alone mean nothing unless the page itself was refused.)
  const botCheck = !showsBooking && !contactForms.length
    && ((BOT_CHECK.test(page.title) && (short || blockedStatus)) || (short && BOT_CHECK.test(page.text)) || (blockedStatus && short && BOT_CHECK_EMBED.test(page.embeds)));
  const evidence: Evidence = {
    slots: slotsSeen ? uniqueSlots.slice(0, 6) : [],
    calendar,
    requestForms,
    contactForms,
    phones: phones.slice(0, 3),
    emails: dedupe(emails.map((x) => x.toLowerCase())).slice(0, 2),
    callToBook: clean(page.text.match(CALL_TO_BOOK)?.[0] ?? "").slice(0, 200) || null,
    // A login counts as "booking needs a login" only on the booking path, and only when the page shows no booking itself.
    loginWall: (!!ctx.bookingContext || onProvider) && hasLogin && !showsBooking && !botCheck && (LOGIN_PAGE.test(`${page.title} ${page.h1} ${path}`) || page.text.length < 1500),
    loginToBook: dedupe(loginToBook).slice(0, 3),
    botCheck,
    accountControls: dedupe(accountControls).slice(0, 4),
    patientFiles: dedupe(patientFiles).slice(0, 4),
    chat,
    bookingControls: all.filter((c) => c.booking).length,
    refusedBooking: dedupe(refusedBooking).slice(0, 4),
  };
  return { controls: ordered, all, refused, evidence };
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
  return `[${c.n}] ${c.kind} "${c.label}"${where}${c.portal ? " (the patients' portal: you may look, you cannot sign in)" : ""}`;
}

/** What the program itself sees on the page, in plain words, for the model and for the log. */
export function describeEvidence(e: Evidence): string {
  const lines = [
    e.slots.length ? `Times a patient could pick are shown (${e.slots.slice(0, 4).join(", ")}).` : "",
    e.calendar ? "A calendar of days is shown." : "",
    ...e.requestForms.map((f) => `A form to ask for an appointment is on the page (it ${f.why}: ${f.fields.join(", ") || "its fields have no labels"}).`),
    ...e.contactForms.map((f) => `A general contact form is on the page (${f.fields.join(", ") || "its fields have no labels"}).`),
    e.phones.length ? `A phone number is on the page (${e.phones[0]}).` : "",
    e.loginWall ? "This page asks for a login and shows no booking." : "",
    e.botCheck ? "This page is a check that the visitor is a person." : "",
    e.patientFiles.length ? `Patient forms are offered as files (${e.patientFiles.join(", ")}).` : "",
  ].filter(Boolean);
  return lines.join(" ") || "No times, calendar, form or phone number is on this page.";
}
