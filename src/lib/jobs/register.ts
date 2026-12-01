// Side-effect imports: each module registers its job handlers.
import "../pipeline/discover";
import "../pipeline/contact";
import "../pipeline/test";
import "../pipeline/audit/run";
import "../pipeline/score";
import "../pipeline/teaserJobs";
import "../pipeline/releaseShortTeasers"; // one-off: first emails held for two findings (owner approved 2026-11-28)
import "../sitetest/run";
import "../reviews/jobs";
import "../pages/jobs";
import "../payments/jobs";
import "../sending/send";
import "../sending/dns";
import "../sending/events";
import "../replies/ingest";
import "../calls/engine"; // phone agent: placing calls, after-call review, housekeeping
import "../schedule"; // scheduler tasks, retests, monthly reports, owner alerts
import "../letters/jobs"; // letters by post: daily preparation, posting approved letters
import "../patientTest/jobs"; // AI Patient Test: one run of the browsing agent (test mode only)
import "../patientTest/purge"; // crawler opt-out: delete a site's recordings and clips, and the daily sweep
