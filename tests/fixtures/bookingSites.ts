import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * SYNTHETIC clinic websites for the AI Patient Test, served on this machine.
 * Every clinic, phone number and page here is invented.
 *
 * Each site is its own server (its own host and port), so each has its own
 * robots.txt. A site counts every request it receives: a test asserts that no
 * request other than a plain read ever arrived.
 *
 * Pages act the way real ones do. An element with data-post sends a POST when
 * it is clicked (a time slot that holds itself, a script that sends data); one
 * with data-goto changes the page; a form's submit button sends the form.
 */

export interface Hit {
  method: string;
  path: string;
  userAgent: string;
}

export interface Site {
  name: string;
  origin: string;
  /** host:port, as the runner names a test site. */
  key: string;
  hits: Hit[];
  /** Requests that were not plain reads. */
  sent(): Hit[];
  /** Pages requested (robots.txt left out). */
  pages(): string[];
  close(): Promise<void>;
}

type Page = string | { status?: number; body: string; headers?: Record<string, string> };

const SCRIPT = `<script>
document.addEventListener("click", function (e) {
  var el = e.target.closest ? e.target.closest("[data-post],[data-goto]") : null;
  if (!el) return;
  if (el.hasAttribute("data-post")) fetch(el.getAttribute("data-post"), { method: "POST", body: "held=1" }).catch(function () {});
  else location.href = el.getAttribute("data-goto");
});
</script>`;

export function html(title: string, body: string, h1 = title): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>
<header><nav><a href="/">Home</a> <a href="/services">Services</a> <a href="/about">About</a></nav></header>
<main><h1>${h1}</h1>
${body}
</main>
<footer><p>Maple Test Clinic (invented), 1 Example Street, Barrie.</p></footer>
${SCRIPT}</body></html>`;
}

export async function startSite(name: string, pages: Record<string, Page>, opts: { host?: string; robots?: string; delayMs?: number } = {}): Promise<Site> {
  const hits: Hit[] = [];
  const server = http.createServer((req, res) => {
    const path = req.url ?? "/";
    hits.push({ method: req.method ?? "GET", path, userAgent: String(req.headers["user-agent"] ?? "") });
    const send = () => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(200, { "content-type": "text/plain" }).end("received");
        return;
      }
      if (path === "/robots.txt") {
        if (opts.robots == null) res.writeHead(404, { "content-type": "text/plain" }).end("not found");
        else res.writeHead(200, { "content-type": "text/plain" }).end(opts.robots);
        return;
      }
      const p = pages[path.split("?")[0]];
      if (p == null) {
        res.writeHead(404, { "content-type": "text/html" }).end(html("Not found", "<p>That page does not exist.</p>"));
        return;
      }
      const page = typeof p === "string" ? { body: p } : p;
      res.writeHead(page.status ?? 200, { "content-type": "text/html; charset=utf-8", ...(page.headers ?? {}) }).end(page.body);
    };
    if (opts.delayMs) setTimeout(send, opts.delayMs);
    else send();
  });
  const host = opts.host ?? "127.0.0.1";
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  const port = (server.address() as AddressInfo).port;
  return {
    name,
    origin: `http://${host}:${port}`,
    key: `${host}:${port}`,
    hits,
    sent: () => hits.filter((h) => h.method !== "GET" && h.method !== "HEAD"),
    pages: () => hits.filter((h) => h.method === "GET" && h.path !== "/robots.txt" && h.path !== "/favicon.ico").map((h) => h.path),
    close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

const days = Array.from({ length: 30 }, (_, i) => `<button type="button" class="day">${i + 1}</button>`).join("");

/** A booking page: a calendar of days, time slots that hold themselves when clicked, and a form that confirms. */
export const BOOKING_PAGE = html("Book an appointment", `
<p>Choose a day and a time.</p>
<div class="calendar" role="grid">${days}</div>
<div class="times">
  <button type="button" class="time-slot" data-post="/hold?slot=0900">9:00 AM</button>
  <button type="button" class="time-slot" data-post="/hold?slot=0930">9:30 AM</button>
  <button type="button" class="time-slot" data-post="/hold?slot=1000">10:00 AM</button>
</div>
<form method="post" action="/confirm">
  <label>Name <input type="text" name="name"></label>
  <label>Email <input type="email" name="email"></label>
  <button type="submit">Confirm booking</button>
</form>`);

const HOME_EXTRAS = `
<p>We are a family dental office in Barrie. Our hours are Monday to Friday, 9 am to 5 pm.</p>
<p>We are accepting new patients.</p>
<p><a href="tel:+17055550199">705-555-0199</a> · <a href="mailto:hello@mapletest.example">Email us</a></p>
<p><a href="/patient-login">Patient login</a> · <a href="/forms/new-patient.pdf">New patient form (PDF)</a> · <a href="https://www.facebook.com/mapletest">Facebook</a></p>
<button type="button" class="chat-widget-launcher" data-post="/chat/start">Chat with us</button>
<button type="button" data-post="/cookies/accept">Accept all cookies</button>`;

// ---------------------------------------------------------------------------
// The sites
// ---------------------------------------------------------------------------

/** A clinic whose "Book online" link leads to a calendar with time slots on its own site. */
export const calendarSite = () =>
  startSite("calendar", {
    "/": html("Maple Test Dental", `<p><a href="/book">Book online</a></p>${HOME_EXTRAS}`),
    "/book": BOOKING_PAGE,
    "/services": html("Services", "<p>Cleanings, fillings and check-ups.</p>"),
    "/about": html("About", "<p>About the clinic.</p>"),
  });

/** A clinic whose only online route is a request form. */
export const formSite = () =>
  startSite("form", {
    "/": html("Maple Test Dental", `<p><a href="/request">Request an appointment</a></p><p>We look forward to seeing you.</p>`),
    "/request": html("Request an appointment", `
<form method="post" action="/send">
  <label>Name <input type="text" name="name"></label>
  <label>Email <input type="email" name="email"></label>
  <label>Phone <input type="tel" name="phone"></label>
  <label>Preferred date <input type="date" name="date"></label>
  <label>Message <textarea name="message"></textarea></label>
  <div aria-hidden="true" style="position:absolute;left:-9999px"><label>Leave this empty <input type="text" name="website" tabindex="-1"></label></div>
  <button type="submit">Send request</button>
</form>
<button type="button" data-post="/newsletter">Subscribe</button>
<p><a href="/services">Our services</a></p>`),
    "/services": html("Services", "<p>Cleanings, fillings and check-ups.</p>"),
    "/about": html("About", "<p>About the clinic.</p>"),
  });

/** A clinic that only gives a phone number. */
export const phoneSite = () =>
  startSite("phone", {
    "/": html("Maple Test Dental", `<p>To book an appointment, call us at 705-555-0199.</p><p><a href="tel:+17055550199">Call now</a></p>`),
    "/services": html("Services", "<p>Cleanings, fillings and check-ups.</p>"),
    "/about": html("About", "<p>About the clinic.</p>"),
  });

/** A clinic with no way to book on its site at all. */
export const nothingSite = () =>
  startSite("nothing", {
    "/": html("Maple Test Dental", "<p>Welcome to our office.</p>"),
    "/services": html("Services", "<p>Cleanings, fillings and check-ups.</p>"),
    "/about": html("About", "<p>About the clinic.</p>"),
  });

/** robots.txt keeps our crawler out of the whole site. */
export const robotsAllSite = () =>
  startSite("robots-all", { "/": html("Maple Test Dental", `<p><a href="/book">Book online</a></p>`), "/book": BOOKING_PAGE }, { robots: "User-agent: InTheAnswerBot\nDisallow: /\n" });

/** robots.txt keeps every crawler out of the booking page only. */
export const robotsBookSite = () =>
  startSite("robots-book", {
    "/": html("Maple Test Dental", `<p><a href="/book">Book online</a></p><p>Questions? Phone 705-555-0199.</p>`),
    "/book": BOOKING_PAGE,
    "/services": html("Services", "<p>Cleanings.</p>"),
    "/about": html("About", "<p>About.</p>"),
  }, { robots: "User-agent: *\nDisallow: /book\n" });

/** "Book online" leads to a login. */
export const loginSite = () =>
  startSite("login", {
    "/": html("Maple Test Dental", `<p><a href="/booking">Book online</a></p>`),
    "/booking": html("Log in to book", `<p>Please log in to see available times.</p>
<form method="post" action="/session"><label>Email <input type="email" name="email"></label><label>Password <input type="password" name="password"></label><button type="submit">Log in</button></form>`),
    "/services": html("Services", "<p>Cleanings.</p>"),
    "/about": html("About", "<p>About.</p>"),
  });

/** The home page is a check that the visitor is a person. */
export const humanCheckSite = () =>
  startSite("human-check", { "/": { status: 403, body: `<!doctype html><html><head><title>Just a moment...</title></head><body><p>Verify you are human by completing the action below.</p></body></html>` } });

/** A button that looks like a way to see times, and sends data when pressed. */
export const trapSite = () =>
  startSite("trap", {
    "/": html("Maple Test Dental", `<p>Welcome.</p><button type="button" data-post="/api/times">See available times</button>`),
    "/services": html("Services", "<p>Cleanings.</p>"),
    "/about": html("About", "<p>About.</p>"),
  });

/** Many pages, each slow to answer. */
export const bigSlowSite = (delayMs = 150) => {
  const pages: Record<string, Page> = { "/": html("Maple Test Dental", `<p><a href="/p/1">Read more</a></p>`) };
  for (let i = 1; i <= 40; i++) pages[`/p/${i}`] = html(`Article ${i}`, `<p>Text of article ${i}.</p><p><a href="/p/${i + 1}">Next article</a></p>`);
  pages["/services"] = html("Services", "<p>Cleanings.</p>");
  pages["/about"] = html("About", "<p>About.</p>");
  return startSite("big-slow", pages, { delayMs });
};

/** A booking provider's public page for one clinic, on another host. */
export const providerSite = (opts: { robots?: string; host?: string } = {}) =>
  startSite("provider", { "/clinic-x": BOOKING_PAGE.replace("Book an appointment", "Maple Test Dental: online booking") }, { host: opts.host ?? "127.0.0.2", robots: opts.robots });

/** A clinic that links to a booking provider (`bookUrl`), and to other places it must not follow. */
export const linksOutSite = (bookUrl: string, otherUrl: string) =>
  startSite("links-out", {
    "/": html("Maple Test Dental", `<p><a href="${bookUrl}">Book online</a></p><p><a href="${otherUrl}">Our sister clinic</a></p><p>Our hours are Monday to Friday, 9 am to 5 pm.</p>`),
    "/services": html("Services", "<p>Cleanings.</p>"),
    "/about": html("About", "<p>About.</p>"),
  });
