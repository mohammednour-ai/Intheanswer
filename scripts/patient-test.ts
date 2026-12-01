/**
 * Run the AI Patient Test once, in test mode, and print what the agent did.
 *
 *   npx tsx --env-file-if-exists=.env.local scripts/patient-test.ts https://intheanswer.ca --task dental-toothache-saturday
 *   npx tsx --env-file-if-exists=.env.local scripts/patient-test.ts --site calendar
 *   npx tsx --env-file-if-exists=.env.local scripts/patient-test.ts --site form --task dental-new-patient-checkup
 *
 * Test mode is the only mode there is: the agent opens intheanswer.ca, or one of
 * the invented clinic sites this script starts on this machine with --site
 * (calendar, form, contact, phone, nothing, login, portal, portal-login, botcheck,
 * trap, provider). Any other address is
 * refused before anything is requested from it.
 *
 * It uses the database named in DATABASE_URL (the switch and the limits are
 * read there, and the run is stored there) and one model call per step on your
 * ANTHROPIC_API_KEY. The line must be switched on in that database:
 *   update app_settings set patient_test_enabled = true;
 * Pictures and the screen recording are written under output/patient-test/ on
 * this machine, never to shared storage.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { closeDb } from "../src/lib/db";
import { runPatientTest } from "../src/lib/patientTest/runner";
import { defaultTask, getTask } from "../src/lib/patientTest/tasks";
import { couldNotCompleteLine } from "../src/lib/patientTest/status";
import { outcomeText } from "../src/lib/patientTest/types";
import * as sites from "../tests/fixtures/bookingSites";
import type { Site } from "../tests/fixtures/bookingSites";

const USAGE = "usage: npx tsx --env-file-if-exists=.env.local scripts/patient-test.ts (<url> | --site <name>) [--task <id>]";

function args(argv: string[]) {
  const out: { url?: string; site?: string; task?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--site" || a === "--task") {
      const v = argv[++i];
      if (!v) throw new Error(USAGE);
      out[a === "--site" ? "site" : "task"] = v;
    } else if (a.startsWith("--")) throw new Error(`unknown argument "${a}"\n${USAGE}`);
    else out.url = a;
  }
  if (!out.url === !out.site) throw new Error(USAGE);
  return out;
}

async function startSites(name: string): Promise<{ start: Site; all: Site[] }> {
  if (name === "provider") {
    const provider = await sites.providerSite();
    const clinic = await sites.linksOutSite(`${provider.origin}/clinic-x`, "https://otherclinic.example/");
    return { start: clinic, all: [clinic, provider] };
  }
  const make: Record<string, () => Promise<Site>> = {
    calendar: sites.calendarSite, form: sites.formSite, phone: sites.phoneSite, nothing: sites.nothingSite, login: sites.loginSite, trap: sites.trapSite,
    contact: sites.contactFormSite, portal: sites.portalOpenSite, "portal-login": sites.portalLoginSite, botcheck: sites.humanCheckSite,
  };
  if (!make[name]) throw new Error(`no test site "${name}": choose ${Object.keys(make).join(", ")} or provider`);
  const s = await make[name]();
  return { start: s, all: [s] };
}

async function main() {
  const o = args(process.argv.slice(2));
  const started = o.site ? await startSites(o.site) : null;
  try {
    const task = o.task ? await getTask(o.task) : defaultTask("dental");
    if (!task) throw new Error(`task "${o.task}" does not exist or is switched off`);
    const website = started ? started.start.origin : o.url!;
    console.log(`AI Patient Test, test mode\nStart:  ${website}${started ? `  (invented test site "${o.site}")` : ""}\nTask:   ${task.text}\n`);
    const r = await runPatientTest(
      { website, task, clinicName: started ? "Maple Test Dental (invented)" : null },
      {
        testHosts: started ? started.all.map((s) => s.key) : [],
        putFile: async (key, data) => {
          const file = path.join(process.cwd(), "output", key);
          await fs.mkdir(path.dirname(file), { recursive: true });
          await fs.writeFile(file, data);
          return `local:${key}`;
        },
      },
    );
    console.log(`Result: ${r.status}${r.outcome ? `: ${outcomeText(r.outcome, r.steps.length)}` : r.reasonKind ? ` (${r.reasonKind})` : ""}`);
    const line = r.runId ? couldNotCompleteLine({ status: r.status, reasonKind: r.reasonKind, startedAt: new Date() }) : null;
    if (line) console.log(`Page:   ${line}`);
    console.log(`Why:    ${r.reason}`);
    if (r.status === "refused") return;
    console.log(`\nSteps (${r.steps.length}, ${Math.round(r.durationMs / 1000)} s${r.capped ? `, ended at the ${r.capped} limit` : ""}):`);
    for (const s of r.steps) console.log(`  ${s.n}. ${s.caption}  ${s.url}  [${s.chosenBy}, ${(s.atMs / 1000).toFixed(1)} s${s.httpStatus ? `, HTTP ${s.httpStatus}` : ""}]`);
    if (r.mustCheck.length) {
      console.log("\nWhat every run must check:");
      for (const m of r.mustCheck) console.log(`  - "${m.label}" (${m.why}): ${m.state}${m.by ? ` by the ${m.by}` : ""}`);
    }
    if (r.blockers.length) {
      console.log("\nBlockers:");
      for (const b of r.blockers) console.log(`  - (${b.kind}, step ${b.stepN}) ${b.text}\n      evidence: ${b.evidence}`);
    }
    const facts = Object.entries(r.facts);
    if (facts.length) {
      console.log("\nFacts (each quote is on the page word for word):");
      for (const [k, f] of facts) console.log(`  - ${k}: ${f!.value}\n      "${f!.quote}" (step ${f!.stepN})`);
    }
    if (r.cancelled.length) {
      console.log(`\nRequests cancelled because they were not plain reads: ${r.cancelled.length}`);
      for (const c of r.cancelled.slice(0, 8)) console.log(`  - step ${c.stepN}: ${c.method} ${c.host}${c.path} (${c.type}${c.counts ? "" : ", analytics"})`);
    }
    if (started) console.log(`\nRequests the test site received that were not plain reads: ${started.all.reduce((n, s) => n + s.sent().length, 0)}`);
    console.log(`\nCost:   ${r.costUsd.toFixed(4)} USD${r.model ? ` (${r.model})` : ""}`);
    console.log(`Stored: run ${r.runId}; ${r.steps.filter((s) => s.screenshot).length} picture(s) and ${r.frames.length} recording frame(s) in output/patient-test/${r.runId}/`);
  } finally {
    await Promise.all((started?.all ?? []).map((s) => s.close()));
  }
}

main()
  .then(closeDb)
  .catch(async (err) => {
    console.error((err as Error).message);
    await closeDb();
    process.exit(1);
  });
