import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, db } from "@/lib/db";
import { isOptedOut, resetOptOutCache } from "@/lib/adapters/optout";
import { fetchPage } from "@/lib/adapters/http";
import { runSiteTest } from "@/lib/sitetest/run";
import { PermanentJobError, enqueue } from "@/lib/jobs/queue";
import { runWorkerOnce } from "@/lib/jobs/worker";
import { preflight } from "@/lib/patientTest/limits";
import { LIMITS } from "@/lib/patientTest/types";
import { purgeOptOut, sweepOptOuts } from "@/lib/patientTest/purge";
import { scheduledTasks } from "@/lib/schedule/tick";
import {
  FORM_PER_VISITOR_PER_DAY, OPT_OUT_REASON, OPT_OUT_SOURCE, PURGE_WITHIN_DAYS,
  listOptOutEvents, listOptOuts, optOutSite, reEnableSite, siteFromInput, submitOptOutForm,
} from "@/lib/optouts";
import { addSuppression, isSuppressed } from "@/lib/sending/suppression";
import { deleteFolder, getFile, putFile } from "@/lib/storage";
import { torontoToUtc } from "@/lib/time";
import { makeClinic, makeMessage, resetData } from "./helpers";

// SYNTHETIC data: invented clinics, invented visitors, pictures that are a few bytes of text.

const tue10 = torontoToUtc("2026-11-10", "10:00");
const SITE = "maplegrove.example";
const ME = "owner@intheanswer.test";
const madeRuns: string[] = [];

const optOuts = () => db()<{ domain: string; source: string; reason: string; email: string | null; ip: string | null; suppressed_domain: boolean; purge_due_at: Date | null; purged_at: Date | null; purge_note: string | null }[]>`
  select domain, source, reason, email, ip, suppressed_domain, purge_due_at, purged_at, purge_note from crawler_optouts order by domain`;
const events = () => db()<{ domain: string; event: string; source: string | null; email: string | null; ip: string | null; actor: string | null; at: Date }[]>`
  select domain, event, source, email, ip, actor, at from crawler_optout_events order by id`;
const clinic = async (id: string) => (await db()<{ status: string; status_reason: string | null }[]>`select status::text, status_reason from clinics where id=${id}`)[0];
const jobStatus = async (key: string) => (await db()<{ status: string }[]>`select status::text from jobs where idempotency_key=${key}`)[0]?.status;

/** A finished booking-test run with two pictures, a two-frame recording and a clip, all really stored. */
async function runWithRecording(o: { clinicId: string | null; domain: string; providerDomain?: string | null; stepUrls: string[]; clip?: boolean }) {
  const sql = db();
  const [r] = await sql<{ id: string }[]>`
    insert into patient_test_runs (clinic_id, task_id, task_text, website, domain, provider_domain, mode, status, outcome, pages)
    values (${o.clinicId}, 'dental-toothache-saturday', 'I have a toothache. Find a time this Saturday morning at this clinic.',
            ${`https://${o.domain}/`}, ${o.domain}, ${o.providerDomain ?? null}, 'test', 'done', 'booking_step', ${o.stepUrls.length})
    returning id`;
  madeRuns.push(r.id);
  const shots: string[] = [];
  for (const [i, url] of o.stepUrls.entries()) {
    const ref = await putFile(`patient-test/${r.id}/step-${String(i + 1).padStart(2, "0")}.jpg`, Buffer.from(`picture of ${url}`), "image/jpeg");
    shots.push(ref);
    await sql`insert into patient_test_steps (run_id, n, url, caption, action, screenshot, at_ms) values (${r.id}, ${i + 1}, ${url}, 'Opened a page.', 'open', ${ref}, ${i * 1000})`;
  }
  const frames = [];
  for (const n of [1, 2]) frames.push({ n, atMs: n * 500, file: await putFile(`patient-test/${r.id}/frame-00${n}.jpg`, Buffer.from(`frame ${n}`), "image/jpeg") });
  await sql`update patient_test_runs set frames=${sql.json(frames as never)} where id=${r.id}`;
  // a file no row points to: a frame written after the run row was saved
  const stray = await putFile(`patient-test/${r.id}/frame-099.jpg`, Buffer.from("stray"), "image/jpeg");
  if (o.clip && o.clinicId) await sql`insert into clips (code, clinic_id, run_id, status) values (${"clip-" + r.id.slice(0, 8)}, ${o.clinicId}, ${r.id}, 'ready')`;
  return { id: r.id, shots, frames: frames.map((f) => f.file), stray };
}
const stored = async (refs: string[]) => (await Promise.all(refs.map((f) => getFile(f)))).map((b) => b !== null);
const runRow = async (id: string) => (await db()<{ status: string; outcome: string | null; frames: unknown[]; shots: (string | null)[] }[]>`
  select r.status, r.outcome, r.frames, array(select s.screenshot from patient_test_steps s where s.run_id=r.id order by s.n) as shots
  from patient_test_runs r where r.id=${id}`)[0];

beforeEach(async () => {
  await resetData();
  await db()`truncate crawler_optout_events`;
  resetOptOutCache();
});
afterAll(async () => {
  for (const id of madeRuns) await deleteFolder(`patient-test/${id}`).catch(() => {});
  await closeDb();
});

describe("the form on the crawler page", () => {
  it("reads a website address, and nothing else", () => {
    expect(siteFromInput("https://www.MapleGrove.example/contact?x=1")).toBe(SITE);
    expect(siteFromInput("maplegrove.example")).toBe(SITE);
    expect(siteFromInput("book.maplegrove.example/")).toBe("book.maplegrove.example");
    for (const bad of ["", "not a site", "localhost", "192.168.1.4", "203.0.113.9", "mailto:x@maplegrove.example", "ftp://maplegrove.example", "clinic"]) expect(siteFromInput(bad), bad).toBeNull();
  });

  it("is honoured at once, with no verification, and keeps who asked", async () => {
    const r = await submitOptOutForm({ website: "https://www.MapleGrove.example/contact", email: " Dana@MapleGrove.example ", ip: "203.0.113.9" }, tue10);
    expect(r).toEqual({ outcome: "opted_out", domain: SITE });
    const [o] = await optOuts();
    expect(o).toMatchObject({ domain: SITE, source: "form", email: "dana@maplegrove.example", ip: "203.0.113.9", purged_at: null });
    expect(o.purge_due_at!.getTime()).toBe(tue10.getTime() + PURGE_WITHIN_DAYS * 86400e3);
    expect(await events()).toEqual([{ domain: SITE, event: "opted_out", source: "form", email: "dana@maplegrove.example", ip: "203.0.113.9", actor: null, at: tue10 }]);
    // in force already, for the site and everything under it
    expect(await isOptedOut(`https://${SITE}/`)).toBe(true);
    expect(await isOptedOut("https://book.maplegrove.example/times")).toBe(true);
    expect(await isOptedOut("https://othermaplegrove.example/")).toBe(false);
    // the deletion is queued, and the owner is told
    expect(await db()`select kind, payload from jobs where kind='purge_optout'`).toEqual([{ kind: "purge_optout", payload: { domain: SITE } }]);
    expect(await db()`select subject from messages where type='owner_alert'`).toEqual([{ subject: `Crawler opt-out: ${SITE}` }]);
    // asked again: still one opt-out, the first asker kept, no second alert
    expect(await submitOptOutForm({ website: SITE, email: "other@maplegrove.example", ip: "203.0.113.10" }, tue10)).toEqual({ outcome: "already", domain: SITE });
    expect(await optOuts()).toHaveLength(1);
    expect((await optOuts())[0].email).toBe("dana@maplegrove.example");
    expect(await db()`select 1 from messages where type='owner_alert'`).toHaveLength(1);
  });

  it("applies nothing for a bot, for something that is not a site, for our own site, or for an address shared by many sites", async () => {
    expect(await submitOptOutForm({ website: SITE, ip: "203.0.113.9", honeypot: "x" }, tue10)).toEqual({ outcome: "bot" });
    expect(await submitOptOutForm({ website: "please stop", ip: "203.0.113.9" }, tue10)).toEqual({ outcome: "invalid" });
    expect(await submitOptOutForm({ website: "https://intheanswer.ca/bot", ip: "203.0.113.9" }, tue10)).toEqual({ outcome: "own_site", domain: "intheanswer.ca" });
    expect(await events()).toHaveLength(0);
    // one visitor's word must not close every clinic on a website builder or under a provincial suffix
    expect(await submitOptOutForm({ website: "wixsite.com", ip: "203.0.113.9" }, tue10)).toEqual({ outcome: "needs_owner", domain: "wixsite.com" });
    expect(await submitOptOutForm({ website: "on.ca", ip: "203.0.113.9" }, tue10)).toEqual({ outcome: "needs_owner", domain: "on.ca" });
    expect(await optOuts()).toHaveLength(0);
    expect((await events()).map((e) => e.event)).toEqual(["needs_owner", "needs_owner"]);
    expect(await db()`select 1 from messages where type='owner_alert' and subject like 'Crawler opt-out asked for a shared address%'`).toHaveLength(2);
    // a clinic's own address on such a host is honoured like any other
    expect(await submitOptOutForm({ website: "https://mapleclinic.wixsite.com/home", ip: "203.0.113.9" }, tue10)).toEqual({ outcome: "opted_out", domain: "mapleclinic.wixsite.com" });
  });

  it("takes a few sites a day from one visitor; past that nothing is applied, the request is kept and the owner is told", async () => {
    const ip = "203.0.113.77";
    for (let i = 0; i < FORM_PER_VISITOR_PER_DAY; i++) {
      expect((await submitOptOutForm({ website: `clinic${i}.example`, ip }, tue10)).outcome).toBe("opted_out");
    }
    expect(await submitOptOutForm({ website: "clinic-six.example", email: "front@clinic-six.example", ip }, tue10)).toEqual({ outcome: "over_limit", domain: "clinic-six.example" });
    expect(await optOuts()).toHaveLength(FORM_PER_VISITOR_PER_DAY);
    expect(await isOptedOut("clinic-six.example")).toBe(false);
    expect((await events()).at(-1)).toMatchObject({ domain: "clinic-six.example", event: "over_limit", email: "front@clinic-six.example", ip });
    expect(await db()`select 1 from messages where type='owner_alert' and subject like 'Crawler opt-out form: one visitor%'`).toHaveLength(1);
    // another visitor is not held by it, and a day later the first one is not either
    expect((await submitOptOutForm({ website: "clinic-six.example", ip: "203.0.113.78" }, tue10)).outcome).toBe("opted_out");
    expect((await submitOptOutForm({ website: "clinic-seven.example", ip }, new Date(tue10.getTime() + 25 * 3600e3))).outcome).toBe("opted_out");
  });
});

describe("what an opt-out stops", () => {
  it("nothing reads the site any more: the page fetcher, the site test and the booking test all refuse", async () => {
    await db()`update app_settings set patient_test_enabled=true, patient_test_mode='test' where id`;
    const asBookingTest = () => preflight({ website: `https://${SITE}/`, clinicId: null, testHosts: [SITE], limits: LIMITS, now: tue10 });
    expect((await asBookingTest()).ok).toBe(true); // before the opt-out it would run
    // a copy of a page we read earlier
    await db()`insert into page_cache (url, domain, http_status, content_type, body) values (${`https://${SITE}/`}, ${SITE}, 200, 'text/html', '<html><body>Hours: 9 to 5</body></html>')`;

    await optOutSite({ website: SITE, source: "form", ip: "203.0.113.9" }, tue10);

    // the page fetcher: not requested, and not served from the older copy either
    expect(await fetchPage(`https://${SITE}/`)).toMatchObject({ status: 0, body: "", fromCache: false, robotsAllowed: false, error: "the site opted out of our crawler" });
    expect((await fetchPage(`https://www.${SITE}/contact`)).error).toBe("the site opted out of our crawler");
    // the site test: refused at its entry, before its own browser could open a page; not retried
    const refused = await runSiteTest(`https://${SITE}/`, { cap: 5, cacheDays: 7 }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(PermanentJobError);
    expect((refused as Error).message).toMatch(/opted out of our crawler/);
    // the booking test: refused before anything is requested
    expect(await asBookingTest()).toEqual({ ok: false, reason: `${SITE} asked our crawler to stay away` });
  });

  it("closes the clinic to all outreach, cancels its unsent mail and its queued tests, and suppresses the domain", async () => {
    const sql = db();
    const main = await makeClinic({ name: "Maple Grove Dental", domain: SITE, website: `https://${SITE}/`, status: "queued" });
    const branch = await makeClinic({ name: "Maple Grove Ortho", domain: `ortho.${SITE}`, website: `https://ortho.${SITE}/`, status: "contacted" });
    const customer = await makeClinic({ name: "Maple Grove Kids", domain: `kids.${SITE}`, website: `https://kids.${SITE}/`, status: "customer" });
    const other = await makeClinic({ name: "Birch Dental", domain: "birch.example", website: "https://birch.example/", status: "queued" });
    await sql`insert into contacts (clinic_id, email, source_url, on_own_domain, is_primary) values (${main}, 'office.maplegrove@mail.example', 'https://maplegrove.example/contact', false, true)`;
    const first = await makeMessage({ clinic_id: main, type: "first_email", status: "approved", to_email: "office.maplegrove@mail.example" });
    const teaser = await makeMessage({ clinic_id: branch, type: "self_serve_teaser", status: "pending_review", to_email: "hello@ortho.maplegrove.example" });
    const receipt = await makeMessage({ clinic_id: customer, type: "payment_receipt", status: "approved", to_email: "pay@kids.maplegrove.example" });
    const theirs = await makeMessage({ clinic_id: other, type: "first_email", status: "approved", to_email: "info@birch.example" });
    await enqueue("site_test", "t:site", { clinicId: main, runLabel: "2026-11" });
    await enqueue("patient_test_run", "t:book", { clinicId: branch });
    await enqueue("patient_test_run", "t:book-site", { website: `https://book.${SITE}/`, taskId: "dental-toothache-saturday" });
    await enqueue("audit_clinic", "t:other", { clinicId: other });

    const r = await optOutSite({ website: `https://www.${SITE}/`, source: "form", ip: "203.0.113.9" }, tue10);
    expect(r.outcome).toBe("opted_out");
    expect(r.clinics!.map((c) => c.name).sort()).toEqual(["Maple Grove Dental", "Maple Grove Kids", "Maple Grove Ortho"]);
    expect(r).toMatchObject({ jobsCancelled: 3, suppressedDomain: true });

    // the clinics: closed the way "do not contact" closes one; a paying customer keeps its status
    expect(await clinic(main)).toEqual({ status: "suppressed", status_reason: OPT_OUT_REASON });
    expect(await clinic(branch)).toEqual({ status: "suppressed", status_reason: OPT_OUT_REASON });
    expect((await clinic(customer)).status).toBe("customer");
    expect((await clinic(other)).status).toBe("queued");
    // unsent mail: cancelled, except what a customer is owed
    const status = async (id: string) => (await sql<{ status: string }[]>`select status::text from messages where id=${id}`)[0].status;
    expect(await status(first)).toBe("cancelled");
    expect(await status(teaser)).toBe("cancelled");
    expect(await status(receipt)).toBe("approved");
    expect(await status(theirs)).toBe("approved");
    // queued tests: cancelled, the other clinic's left alone
    expect([await jobStatus("t:site"), await jobStatus("t:book"), await jobStatus("t:book-site"), await jobStatus("t:other")]).toEqual(["cancelled", "cancelled", "cancelled", "queued"]);
    // email: the domain, and the address the clinic published elsewhere
    expect(await sql`select value, reason, source from suppressions where kind='domain'`).toEqual([{ value: SITE, reason: OPT_OUT_REASON, source: OPT_OUT_SOURCE }]);
    expect((await isSuppressed("anyone@maplegrove.example")).suppressed).toBe(true);
    expect((await isSuppressed("office.maplegrove@mail.example")).suppressed).toBe(true);
    expect((await isSuppressed("info@birch.example")).suppressed).toBe(false);
    expect((await optOuts())[0].suppressed_domain).toBe(true);
    expect((await listOptOuts())[0]).toMatchObject({ domain: SITE, clinics: 3 });
  });
});

describe("deleting its recordings and clips", () => {
  it("the job an opt-out queues deletes the pictures, the recording, the clips and the page copies, keeps the run as a record, and says when it finished", async () => {
    const sql = db();
    const main = await makeClinic({ name: "Maple Grove Dental", domain: SITE, website: `https://${SITE}/`, status: "contacted" });
    const other = await makeClinic({ name: "Birch Dental", domain: "birch.example", website: "https://birch.example/", status: "contacted" });
    const own = await runWithRecording({ clinicId: main, domain: SITE, stepUrls: [`https://${SITE}/`, `https://${SITE}/book`], clip: true });
    // another clinic's run that followed its booking link to a page of the opted-out site
    const visiting = await runWithRecording({ clinicId: other, domain: "birch.example", providerDomain: `book.${SITE}`, stepUrls: ["https://birch.example/", `https://book.${SITE}/birch`], clip: true });
    // a run that has nothing to do with the site
    const apart = await runWithRecording({ clinicId: other, domain: "birch.example", stepUrls: ["https://birch.example/contact"] });
    await sql`insert into page_cache (url, domain, http_status, content_type, body) values
      (${`https://${SITE}/`}, ${SITE}, 200, 'text/html', 'home'), ('https://birch.example/', 'birch.example', 200, 'text/html', 'home')`;
    expect(await stored([...own.shots, ...own.frames, own.stray])).toEqual([true, true, true, true, true]);

    await optOutSite({ website: SITE, source: "form", ip: "203.0.113.9" }, tue10);
    const done = await runWorkerOnce({ kinds: ["purge_optout"] });
    expect(done).toMatchObject({ done: 1, failed: 0 });

    // its own run: every picture, every frame, and the file no row pointed to
    expect(await stored([...own.shots, ...own.frames, own.stray])).toEqual([false, false, false, false, false]);
    expect(await runRow(own.id)).toEqual({ status: "done", outcome: "booking_step", frames: [], shots: [null, null] }); // the run stays, without pictures
    // the visiting run: its recording, and the picture taken on the opted-out site; its picture of its own site stays
    expect(await stored([visiting.shots[0], visiting.shots[1], ...visiting.frames])).toEqual([true, false, false, false]);
    expect(await runRow(visiting.id)).toMatchObject({ frames: [], shots: [visiting.shots[0], null] });
    // the unrelated run is untouched
    expect(await stored([...apart.shots, ...apart.frames])).toEqual([true, true, true]);
    expect((await runRow(apart.id)).frames).toHaveLength(2);
    // clips made from either run that shows the site are gone
    expect(await sql`select 1 from clips`).toHaveLength(0);
    expect(await sql`select domain from page_cache`).toEqual([{ domain: "birch.example" }]);
    // and the opt-out says when
    const [o] = await optOuts();
    expect(o.purged_at).not.toBeNull();
    expect(o.purge_note).toBe("2 run(s), 7 file(s), 2 clip(s), 1 cached page(s) deleted");
  });

  it("a purge that fails is recorded as not done, and the daily sweep finishes it", async () => {
    const main = await makeClinic({ name: "Maple Grove Dental", domain: SITE, website: `https://${SITE}/`, status: "contacted" });
    const own = await runWithRecording({ clinicId: main, domain: SITE, stepUrls: [`https://${SITE}/`], clip: true });
    await optOutSite({ website: SITE, source: "form", ip: "203.0.113.9" }, tue10);

    const down = { deleteFiles: async () => { throw new Error("storage is down"); } };
    await expect(purgeOptOut(SITE, down)).rejects.toThrow("storage is down");
    expect((await optOuts())[0]).toMatchObject({ purged_at: null, purge_note: "failed: storage is down" });
    expect(await stored(own.shots)).toEqual([true]); // nothing was reported as deleted that is still there
    expect((await runRow(own.id)).shots).toEqual(own.shots);
    expect(await db()`select 1 from clips`).toHaveLength(1);

    // the sweep is a daily task, and it runs with the kill switch on: it deletes and closes, it does not reach out
    const task = scheduledTasks().find((t) => t.name === "optout_sweep")!;
    expect(task).toMatchObject({ every: "day" });
    expect(task.pipeline).toBeFalsy();
    // a clinic found later under the opted-out address is closed by the sweep too
    const late = await makeClinic({ name: "Maple Grove Annex", domain: `annex.${SITE}`, website: `https://annex.${SITE}/`, status: "queued" });

    // still failing a day later: not yet overdue, so no alarm
    expect(await sweepOptOuts(new Date(tue10.getTime() + 86400e3), down)).toEqual({ swept: 1, failed: [SITE], overdue: [] });
    // still failing after the seven days: the owner hears of it
    expect(await sweepOptOuts(new Date(tue10.getTime() + (PURGE_WITHIN_DAYS + 1) * 86400e3), down)).toEqual({ swept: 1, failed: [SITE], overdue: [SITE] });
    expect(await db()`select 1 from messages where type='owner_alert' and subject like 'Overdue: recordings of%'`).toHaveLength(1);

    // storage is back: the next sweep finishes the job
    const at = new Date(tue10.getTime() + 2 * 86400e3);
    expect(await sweepOptOuts(at)).toEqual({ swept: 1, failed: [], overdue: [] });
    expect(await stored([...own.shots, ...own.frames, own.stray])).toEqual([false, false, false, false]);
    expect(await db()`select 1 from clips`).toHaveLength(0);
    const [o] = await optOuts();
    expect(o.purged_at!.getTime()).toBe(at.getTime());
    expect(o.purged_at!.getTime()).toBeLessThan(o.purge_due_at!.getTime());
    expect((await clinic(late)).status).toBe("suppressed");
  });
});

describe("lifting an opt-out", () => {
  it("needs a request from an address at that domain, and only lifts what the opt-out made", async () => {
    const sql = db();
    const main = await makeClinic({ name: "Maple Grove Dental", domain: SITE, website: `https://${SITE}/`, status: "queued" });
    await optOutSite({ website: SITE, source: "form", email: "dana@maplegrove.example", ip: "203.0.113.9" }, tue10);
    const jobsBefore = (await sql`select 1 from jobs`).length;

    // an address somewhere else, however plausible, is not enough
    expect(await reEnableSite({ domain: SITE, requestedBy: "dana.maplegrove@mail.example", actorEmail: ME })).toEqual({
      ok: false, message: `Not lifted: the request must come from an address at ${SITE}, and dana.maplegrove@mail.example is not one.`,
    });
    expect(await reEnableSite({ domain: SITE, requestedBy: "owner@notmaplegrove.example", actorEmail: ME })).toMatchObject({ ok: false });
    expect(await reEnableSite({ domain: SITE, requestedBy: "not an address", actorEmail: ME })).toMatchObject({ ok: false });
    expect(await isOptedOut(SITE)).toBe(true);

    const later = new Date(tue10.getTime() + 3 * 86400e3);
    const r = await reEnableSite({ domain: `https://www.${SITE}/`, requestedBy: "Dana@Office.MapleGrove.example", actorEmail: ME }, later);
    expect(r).toEqual({ ok: true, message: `The opt-out for ${SITE} is lifted: the crawler may read the site again. No clinic was reopened and nothing was queued.` });
    // the crawler may read again, and the email block the opt-out made is gone
    expect(await isOptedOut(SITE)).toBe(false);
    expect(await optOuts()).toHaveLength(0);
    expect(await sql`select 1 from suppressions where kind='domain'`).toHaveLength(0);
    // who asked and who did it, kept after the opt-out itself is gone
    expect((await events()).at(-1)).toMatchObject({ domain: SITE, event: "re_enabled", email: "dana@office.maplegrove.example", actor: ME, at: later });
    expect((await listOptOutEvents()).map((e) => e.event)).toEqual(["re_enabled", "opted_out"]);
    // nothing else moves: the clinic stays closed and nothing is queued
    expect(await clinic(main)).toEqual({ status: "suppressed", status_reason: OPT_OUT_REASON });
    expect((await sql`select 1 from jobs`).length).toBe(jobsBefore);
    expect(await reEnableSite({ domain: SITE, requestedBy: "dana@maplegrove.example", actorEmail: ME })).toEqual({ ok: false, message: `There is no opt-out for ${SITE}.` });
  });

  it("leaves an email suppression that was there before the opt-out", async () => {
    await addSuppression("domain", SITE, "asked us not to write", "owner");
    const r = await optOutSite({ website: SITE, source: "owner", actor: ME }, tue10);
    expect(r).toMatchObject({ outcome: "opted_out", suppressedDomain: false });
    expect((await reEnableSite({ domain: SITE, requestedBy: "dana@maplegrove.example", actorEmail: ME })).ok).toBe(true);
    expect(await db()`select reason, source from suppressions where kind='domain' and value=${SITE}`).toEqual([{ reason: "asked us not to write", source: "owner" }]);
  });
});
