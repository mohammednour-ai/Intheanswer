import type { Metadata } from "next";
import { ownerDetails } from "@/lib/env";
import { BOT_TOKEN, MIN_GAP_MS, USER_AGENT } from "@/lib/adapters/http";
import { DEFAULT_PAGE_CAP } from "@/lib/sitetest/crawl";
import { LIMITS } from "@/lib/patientTest/types";
import { getSettings } from "@/lib/settings";
import { FORM_PER_VISITOR_PER_DAY, PURGE_WITHIN_DAYS } from "@/lib/optouts";
import { optOut } from "./actions";
import site from "../site.module.css";

export const metadata: Metadata = {
  title: "About our crawler",
  description: "InTheAnswerBot reads public clinic websites to prepare reports. What it does and never does, its limits, and two ways to keep it out.",
};

/**
 * The crawler page. Every number on it is read from the code that enforces it,
 * so the page cannot promise a limit the crawler does not keep. The opt-out
 * form posts to ./actions.ts; what an opt-out does is in src/lib/optouts.ts.
 */
export default async function Bot(props: PageProps<"/bot">) {
  const sp = await props.searchParams;
  const o = ownerDetails();
  // the page cap is a setting; if it cannot be read, the number the code starts from
  const pageCap = (await getSettings().catch(() => null))?.crawl_page_cap ?? DEFAULT_PAGE_CAP;
  const gapSeconds = MIN_GAP_MS / 1000;
  return (
    <div className={site.container}>
      <article className={site.prose}>
        <h1>About our crawler</h1>
        <p>
          <code>{BOT_TOKEN}</code> is the crawler of {o.businessName}. It reads the public websites of Ontario clinics to prepare a report for
          each clinic about its own site.
        </p>

        <h2>Who we are</h2>
        <p>
          {o.businessName}, {o.mailingAddress}. Phone {o.phone}, email <a href={`mailto:${o.email}`}>{o.email}</a>.
        </p>

        <h2>What it does</h2>
        <ul>
          <li>
            <strong>The site check.</strong> It reads a clinic&apos;s public pages and looks at what the site states for patients, such as hours,
            whether new patients are accepted, fees and insurance, and whether the pages can be read on a phone.
          </li>
          <li>
            <strong>The booking test.</strong> An AI browsing agent is given one patient task, such as finding a time for a visit, and starts on
            the clinic&apos;s own website. It looks for the way to book and stops at the last step before a booking would be made: seeing the
            calendar is where it ends. If the clinic&apos;s booking link leads to its booking provider&apos;s public page, it may look there
            too, under the same limits.
          </li>
        </ul>

        <h2>What it never does</h2>
        <ul>
          <li>It never logs in, and never gets past a CAPTCHA.</li>
          <li>It never types into a field, submits a form, sends a chat message or creates an account.</li>
          <li>It never picks a time slot.</li>
          <li>It never phones anyone.</li>
        </ul>
        <p>It reads public pages only, and it collects no patient information.</p>

        <h2>Its limits</h2>
        <ul>
          <li>The site check: at most one page every {gapSeconds} seconds, and at most {pageCap} pages a site.</li>
          <li>
            The booking test: at most {LIMITS.maxPages} pages and {LIMITS.maxMs / 1000} seconds a clinic, and one run a clinic every{" "}
            {LIMITS.repeatDays} days.
          </li>
        </ul>

        <h2>How it identifies itself</h2>
        <p>
          Its user agent is <code>{USER_AGENT}</code>. In robots.txt it answers to <code>{BOT_TOKEN}</code>.
        </p>

        <h2 id="opt-out">Two ways to keep it out</h2>
        <p>
          <strong>1. In robots.txt.</strong> Add these two lines to your site&apos;s robots.txt file. A <code>Disallow</code> under{" "}
          <code>User-agent: *</code> is obeyed too.
        </p>
        <pre>
          <code>{`User-agent: ${BOT_TOKEN}\nDisallow: /`}</code>
        </pre>
        <p>
          <strong>2. With this form.</strong> Enter your website&apos;s address. It takes effect at once, and we do not ask you to prove
          anything.
        </p>
        <p>An opt-out by form does more than a line in robots.txt:</p>
        <ul>
          <li>Our crawler stops reading the site: no site check and no booking test.</li>
          <li>We stop all outreach to the clinic: no email, no letter, no call.</li>
          <li>The recordings and clips we hold of the site are deleted within {PURGE_WITHIN_DAYS} days.</li>
        </ul>
        <p>
          To undo it later, write to <a href={`mailto:${o.email}`}>{o.email}</a> from an address at the same domain as the website. We lift an
          opt-out only on such a request.
        </p>

        {sp.done ? (
          <p role="status">
            <strong>Thank you.</strong> An opt-out for a website address takes effect at once: our crawler no longer reads that site, we no
            longer contact that clinic, and what we recorded of it is deleted within {PURGE_WITHIN_DAYS} days. If what you typed was not a
            website address, or you went past the limit below, it was not applied: write to <a href={`mailto:${o.email}`}>{o.email}</a>.
          </p>
        ) : null}

        <form action={optOut} className={site.form}>
          <div className={site.field}>
            <label htmlFor="optout-website">Website address</label>
            <input id="optout-website" name="website" type="text" inputMode="url" autoComplete="url" required maxLength={300} placeholder="yourclinic.ca" />
          </div>
          <div className={site.field}>
            <label htmlFor="optout-email">Your email (optional)</label>
            <input id="optout-email" name="email" type="email" autoComplete="email" maxLength={254} />
          </div>
          {/* left empty by people; filled in by bots */}
          <div className={site.hp} aria-hidden="true">
            <label htmlFor="ita_check_3b">Leave this empty</label>
            <input id="ita_check_3b" name="ita_check_3b" type="text" tabIndex={-1} autoComplete="off" />
          </div>
          <button className={`${site.btnPrimary} ${site.go}`}>Opt this site out</button>
          <p className={site.fine}>
            The email is kept with the request, so we know who asked. We do not write to it. The form takes {FORM_PER_VISITOR_PER_DAY} sites a
            day from one visitor. For more, or for a site that lives on a shared address such as a website builder&apos;s own domain, write
            to {o.email}.
          </p>
        </form>
      </article>
    </div>
  );
}
