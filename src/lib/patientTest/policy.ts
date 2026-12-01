import robotsParser from "robots-parser";
import { BOT_TOKEN, USER_AGENT, getRobots } from "../adapters/http";
import { isOptedOut } from "../adapters/optout";
import { db } from "../db";
import { BOOKING_PROVIDERS, siteKey } from "./classify";
import type { BlockerKind, CancelledRequest } from "./types";

/**
 * Where the agent's browser may go and what it may send: one object, asked by
 * the browser for every document it is about to load and every request it is
 * about to make. The answer does not depend on what the model wrote.
 *
 *  - A request that is not a plain read (GET, HEAD, OPTIONS) is cancelled,
 *    whatever it is and wherever it goes, and written down.
 *  - A page is opened only on the clinic's own site, or on the one other site
 *    reached by following a booking control. Never a second one, never a site
 *    that belongs to another clinic we know, never one that opted out, never
 *    where robots.txt says no to our crawler.
 *  - In test mode nothing is opened outside the test sites.
 */

/** The browser's user agent: an ordinary desktop browser's, with our crawler named in it. */
export const AGENT_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 ${USER_AGENT}`;

/** The only real site a test-mode run may open. Test sites that a test starts are added by the test itself. */
export const TEST_MODE_HOSTS = ["intheanswer.ca"];

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Requests that measure or advertise. One of these cancelled hides no booking tool. */
const MEASUREMENT = [
  "google-analytics.com", "analytics.google.com", "googletagmanager.com", "doubleclick.net", "googleadservices.com", "googlesyndication.com",
  "facebook.com", "facebook.net", "clarity.ms", "hotjar.com", "hotjar.io", "sentry.io", "nr-data.net", "newrelic.com", "cloudflareinsights.com",
  "linkedin.com", "licdn.com", "tiktok.com", "bing.com", "wp.com", "segment.io", "segment.com", "mixpanel.com", "amplitude.com", "fullstory.com",
  "mouseflow.com", "crazyegg.com", "hs-analytics.net", "hsadspixel.net", "pinterest.com", "snapchat.com", "twitter.com", "x.com", "yandex.ru",
  "plausible.io", "usefathom.com", "matomo.cloud", "bugsnag.com", "datadoghq.com", "logrocket.io", "optimizely.com", "vwo.com",
];
const hostIn = (host: string, list: string[]) => list.some((d) => host === d || host.endsWith("." + d));
const hostOf = (key: string) => key.replace(/:\d+$/, "");

export type Refused = { ok: false; why: BlockerKind | "test_mode" | "not_a_page"; evidence: string };
export type DocumentAnswer = { ok: true } | Refused;

export interface PolicyOptions {
  /** The clinic's own site (siteKey of where the run starts). */
  clinicKey: string;
  /** The clinic the run is for, when it is one: its own row is not "another clinic". */
  clinicId?: string | null;
  mode: "test";
  /** Hosts (with port) a test added. In test mode, these and TEST_MODE_HOSTS are all that may be opened. */
  testHosts: string[];
  robots: (url: string) => Promise<boolean>;
  optedOut?: (host: string) => Promise<boolean>;
  isOtherClinic?: (host: string, clinicId: string | null) => Promise<boolean>;
}

/** Is this host the site of a clinic we know, other than the one being tested? */
export async function knownClinicSite(host: string, clinicId: string | null): Promise<boolean> {
  const [r] = await db()`select 1 from clinics where domain = ${host} and (${clinicId}::uuid is null or id <> ${clinicId}) limit 1`;
  return !!r;
}

export class Policy {
  /** The one other site, once a booking control has been followed to it. */
  providerKey: string | null = null;
  /** True only while the runner is following a booking control. A page on another site opens at no other time. */
  followingBooking = false;
  /** The step in progress, for the record of cancelled requests. */
  stepN = 0;
  readonly cancelled: CancelledRequest[] = [];

  constructor(private readonly o: PolicyOptions) {}

  get clinicKey() { return this.o.clinicKey; }

  private testAllows(key: string): boolean {
    if (this.o.testHosts.includes(key)) return true; // a test site, named with its port by the test that started it
    return !/:\d+$/.test(key) && TEST_MODE_HOSTS.includes(key); // siteKey has already dropped "www."
  }

  /** May the tab open this address as its page? Decides, and adopts the booking provider's site the first time one is allowed. */
  async document(url: string): Promise<DocumentAnswer> {
    const key = siteKey(url);
    if (!key) return { ok: false, why: "not_a_page", evidence: `"${url.slice(0, 120)}" is not a web page address` };
    const host = hostOf(key);
    // Test mode comes first: outside the test sites nothing is asked of anyone, not even a robots.txt.
    if (!this.testAllows(key)) return { ok: false, why: "test_mode", evidence: `test mode: ${key} is not a test site` };
    if (key === this.o.clinicKey) {
      return (await this.o.robots(url)) ? { ok: true } : { ok: false, why: "robots_disallowed", evidence: `robots.txt of ${host} disallows ${BOT_TOKEN} at ${pathOf(url)}` };
    }
    if (key === this.providerKey) {
      return (await this.o.robots(url)) ? { ok: true } : { ok: false, why: "provider_disallows_crawlers", evidence: `robots.txt of ${host} disallows ${BOT_TOKEN} at ${pathOf(url)}` };
    }
    // A site the run has not been on.
    if (!this.followingBooking) return { ok: false, why: "leaves_site", evidence: `${host} is not the clinic's site, and no booking control led there` };
    if (this.providerKey) return { ok: false, why: "leaves_site", evidence: `${host} would be a second outside site; the agent opens one at most` };
    if (await (this.o.isOtherClinic ?? knownClinicSite)(host, this.o.clinicId ?? null)) return { ok: false, why: "leaves_site", evidence: `${host} is another clinic's site` };
    if (await (this.o.optedOut ?? isOptedOut)(host)) return { ok: false, why: "provider_opted_out", evidence: `${host} asked our crawler to stay away` };
    if (!(await this.o.robots(url))) return { ok: false, why: "provider_disallows_crawlers", evidence: `robots.txt of ${host} disallows ${BOT_TOKEN} at ${pathOf(url)}` };
    this.providerKey = key;
    return { ok: true };
  }

  /**
   * May the agent read a frame inside the page (a booking widget)? The clinic's own frames and the
   * provider's, under robots.txt; a frame from a known booking provider is adopted as the provider
   * under the same checks a followed link gets. Any other frame is left unread.
   */
  async mayRead(frameUrl: string): Promise<boolean> {
    const key = siteKey(frameUrl);
    if (!key) return false;
    if (key !== this.o.clinicKey && key !== this.providerKey && !hostIn(hostOf(key), BOOKING_PROVIDERS)) return false;
    const was = this.followingBooking;
    this.followingBooking = true;
    try {
      return (await this.document(frameUrl)).ok;
    } finally {
      this.followingBooking = was;
    }
  }

  /**
   * Every request the browser is about to make. False: cancel it. Only plain reads pass; anything
   * else (a form post, a script's POST, a PUT, a DELETE) is cancelled and written down.
   */
  request(method: string, url: string, type: string): boolean {
    const m = method.toUpperCase();
    if (READS.has(m)) return true;
    this.note(m, url, type);
    return false;
  }

  /** Something the hooks inside the page stopped (a form about to be sent, a socket about to open). */
  note(method: string, url: string, type: string) {
    let host = "", path = "";
    try {
      const u = new URL(url);
      host = u.host.toLowerCase();
      path = u.pathname.slice(0, 120);
    } catch {
      path = url.slice(0, 120);
    }
    const counts = type !== "ping" && type !== "cspviolationreport" && type !== "beacon" && !hostIn(host.replace(/:\d+$/, ""), MEASUREMENT);
    if (this.cancelled.length < 200) this.cancelled.push({ stepN: this.stepN, method, host, path, type, counts });
  }

  /** Cancelled requests that could have carried a booking tool's data (not analytics, not a beacon). */
  get cancelledThatCount(): CancelledRequest[] {
    return this.cancelled.filter((c) => c.counts);
  }
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return (u.pathname + u.search).slice(0, 120);
  } catch {
    return url.slice(0, 120);
  }
}

/**
 * robots.txt for our crawler, asked before every page the agent opens. A test site's file is read
 * directly from the test server; every other site goes through the polite reader the rest of the
 * system uses (one request per host every few seconds, public addresses only).
 */
export function robotsChecker(testHosts: string[] = []): (url: string) => Promise<boolean> {
  const byOrigin = new Map<string, Promise<string>>();
  return async (url: string) => {
    const u = new URL(url);
    const key = siteKey(url)!;
    let txt = byOrigin.get(u.origin);
    if (!txt) {
      txt = testHosts.includes(key)
        ? fetch(`${u.origin}/robots.txt`, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(5000) })
            .then((r) => (r.status === 200 ? r.text() : ""))
            .catch(() => "")
        : getRobots(u.origin).then((r) => r.txt);
      byOrigin.set(u.origin, txt);
    }
    const body = await txt;
    if (!body) return true; // no robots.txt: allowed
    return robotsParser(`${u.origin}/robots.txt`, body).isAllowed(url, BOT_TOKEN) !== false;
  };
}
