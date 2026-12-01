import { fetchPage, siteDomain, getRobots } from "../adapters/http";
import { parsePage, type ParsedPage } from "../site/parse";

/**
 * Breadth-first crawl of the clinic's own site for the site test.
 * Polite: robots.txt respected (inside fetchPage), one request per host every
 * few seconds, a hard page cap (default 40), same site only, pages cached.
 */

export interface CrawledPage extends ParsedPage {
  depth: number;
  status: number;
  finalUrl: string;
  /** False when the redirect target is not known (old cache row): no HTTPS or redirect conclusion may be drawn. */
  finalUrlKnown?: boolean;
}

export interface Crawl {
  website: string;
  domain: string;
  home: CrawledPage | null;
  homeRedirectedToHttps: boolean | null;
  pages: CrawledPage[];
  /** Internal URLs we requested and their status (0 = could not be requested). */
  statuses: Map<string, { status: number; reason?: string; foundOn: string[] }>;
  /** Internal links found but not fetched because the cap was reached. */
  notVisited: string[];
  robotsTxt: string;
  robotsStatus: number;
  cap: number;
}

const SKIP_RE = /\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|mp4|mov|ics)(\?|$)|\/(wp-admin|wp-login|cart|checkout|account|feed|wp-json)\b|[?&](replytocom|share|print)=/i;

export function normalize(u: string): string {
  const x = new URL(u);
  x.hash = "";
  let p = x.pathname.replace(/\/+$/, "") || "/";
  p = p.replace(/\/index\.(html?|php)$/i, "") || "/";
  return `${x.protocol}//${x.hostname.replace(/^www\./, "")}${p}${x.search}`;
}

/** Pages read of one site when no other cap is set (app_settings.crawl_page_cap starts at the same number). */
export const DEFAULT_PAGE_CAP = 40;

export async function crawlSite(website: string, cap = DEFAULT_PAGE_CAP): Promise<Crawl> {
  const domain = siteDomain(website);
  const origin = new URL(website).origin;
  const robots = await getRobots(origin);
  const statuses: Crawl["statuses"] = new Map();
  const pages: CrawledPage[] = [];
  const queue: { url: string; depth: number; from: string }[] = [{ url: website, depth: 0, from: "(start)" }];
  const seen = new Set<string>([normalize(website)]);
  const notVisited: string[] = [];

  while (queue.length) {
    const next = queue.shift()!;
    if (pages.length >= cap) {
      notVisited.push(next.url);
      continue;
    }
    const f = await fetchPage(next.url);
    const key = normalize(next.url);
    const prev = statuses.get(key);
    statuses.set(key, {
      status: f.robotsAllowed ? f.status : 0,
      reason: f.robotsAllowed ? f.error : "disallowed by robots.txt",
      foundOn: [...(prev?.foundOn ?? []), next.from],
    });
    if (!f.robotsAllowed || f.status !== 200 || !f.body || !/html/i.test(f.contentType || "text/html")) continue;
    const parsed = parsePage(f.finalUrl, f.body);
    const page: CrawledPage = { ...parsed, depth: next.depth, status: f.status, finalUrl: f.finalUrl, finalUrlKnown: f.finalUrlKnown };
    pages.push(page);
    for (const l of parsed.links) {
      let host: string;
      try {
        host = siteDomain(l.href);
      } catch {
        continue;
      }
      if (host !== domain || SKIP_RE.test(l.href)) continue;
      const k = normalize(l.href);
      if (seen.has(k)) {
        const st = statuses.get(k);
        if (st && !st.foundOn.includes(page.url)) st.foundOn.push(page.url);
        continue;
      }
      seen.add(k);
      queue.push({ url: l.href, depth: next.depth + 1, from: page.url });
    }
  }

  const home = pages.find((p) => p.depth === 0) ?? null;
  let homeRedirectedToHttps: boolean | null = null;
  // Only when we know where the request ended; otherwise it stays "not known".
  if (home && home.finalUrlKnown !== false) homeRedirectedToHttps = home.finalUrl.startsWith("https://");
  return { website, domain, home, homeRedirectedToHttps, pages, statuses, notVisited, robotsTxt: robots.txt, robotsStatus: robots.status, cap };
}
