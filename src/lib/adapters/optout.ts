import { db } from "../db";

/**
 * Crawler opt-outs: sites that asked our crawler to stay away (table
 * crawler_optouts). Every reader honours them: the polite page fetcher
 * (http.ts) and the AI Patient Test's browser (src/lib/patientTest).
 *
 * A domain is stored without "www."; an opt-out covers its subdomains too.
 */

const TTL_MS = 60_000;
let cache: { at: number; domains: Set<string> } | null = null;

export function optOutKey(hostOrUrl: string): string {
  let h = hostOrUrl.trim().toLowerCase();
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(h)) h = new URL(h).hostname;
  } catch {
    /* not a URL: treat as a host */
  }
  return h.replace(/^www\./, "").replace(/\.$/, "");
}

async function load(): Promise<Set<string>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.domains;
  let domains = new Set<string>();
  try {
    const rows = await db()<{ domain: string }[]>`select domain from crawler_optouts`;
    domains = new Set(rows.map((r) => optOutKey(r.domain)));
  } catch (e) {
    // The table arrives with the patient-test migration. Before it is applied there are no opt-outs to honour.
    if ((e as { code?: string }).code !== "42P01") throw e;
  }
  cache = { at: Date.now(), domains };
  return domains;
}

/** Has this site (or the site it is a subdomain of) asked our crawler to stay away? */
export async function isOptedOut(hostOrUrl: string): Promise<boolean> {
  const domains = await load();
  if (domains.size === 0) return false;
  const parts = optOutKey(hostOrUrl).split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    if (domains.has(parts.slice(i).join("."))) return true;
  }
  return false;
}

/** Record an opt-out. Idempotent. Takes effect at once in this process, within a minute in others. */
export async function addOptOut(hostOrUrl: string, reason: string, source: "owner" | "email" | "form" = "owner", note: string | null = null): Promise<string> {
  const domain = optOutKey(hostOrUrl);
  if (!domain.includes(".")) throw new Error(`"${hostOrUrl}" is not a site address`);
  await db()`insert into crawler_optouts (domain, reason, source, note) values (${domain}, ${reason.slice(0, 300)}, ${source}, ${note})
             on conflict (domain) do nothing`;
  cache = null;
  return domain;
}

export async function removeOptOut(hostOrUrl: string): Promise<void> {
  await db()`delete from crawler_optouts where domain = ${optOutKey(hostOrUrl)}`;
  cache = null;
}

/** Tests: forget what was read. */
export function resetOptOutCache() {
  cache = null;
}
