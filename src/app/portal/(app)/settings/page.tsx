import { requireOwner } from "@/lib/auth";
import { db } from "@/lib/db";
import { getSettings, getModes, MODE_TYPES, effectiveDryRun } from "@/lib/settings";
import { warmupCapForDate } from "@/lib/sending/rules";
import { localDate } from "@/lib/time";
import { ownerDetailsComplete } from "@/lib/env";
import {
  setModeAction,
  setKillSwitchAction,
  clearAutoPauseAction,
  saveSendingAction,
  setLiveAction,
  saveCityAction,
  toggleTargetAction,
  saveQuestionsAction,
  saveSectorAction, checkDnsAction } from "./actions";
import type { DnsCheck } from "@/lib/sending/dns";
import { ONTARIO_MUNICIPALITIES, cityKey } from "@/lib/site/ontarioCities";
import { setCityActiveAction, addCitiesAction } from "./actions";
import { setCallsEnabledAction, saveCallSettingsAction } from "../calls/actions";
import { callsReady } from "@/lib/calls/rules";
import { callingHours } from "@/lib/calls/request";
import { displayPhone } from "@/lib/calls/phone";
import { CALL_VOICES, resolveVoice } from "@/lib/calls/voices";
import { PILLARS, PILLAR_ORDER, PROMISES, PROMISE_ORDER, TIERS, TIER_ORDER, priceText, termText } from "@/lib/offer";
import { switchesFrom } from "@/lib/offerSwitches";
import { saveOfferSwitchesAction } from "./actions";
import { env } from "@/lib/env";

export default async function SettingsPage(props: PageProps<"/portal/settings">) {
  await requireOwner();
  const sp = await props.searchParams;
  const cityMsg = typeof sp.cities === "string" ? sp.cities.slice(0, 600) : null;
  const s = await getSettings();
  const dns = s.dns_detail as DnsCheck | null;
  const modes = await getModes();
  const dry = await effectiveDryRun(s);
  const owner = ownerDetailsComplete();
  const sql = db();
  const sectors = await sql`select * from sectors order by id`;
  const targets = await sql`
    select t.id, t.active, s.name as sector, c.name as city, t.last_run_at
    from discovery_targets t join sectors s on s.id=t.sector_id join cities c on c.id=t.city_id where c.active order by c.name, s.id`;
  const qsets = await sql`select distinct on (sector_id) * from question_sets where active order by sector_id, version desc`;
  const cityRows = await sql<{ name: string; active: boolean; clinics: number; requests: number; last_run: Date | null }[]>`
    select c.name, c.active,
      (select count(*)::int from clinics k where k.city_id=c.id) as clinics,
      (select count(*)::int from self_serve_requests r join clinics k on k.id=r.clinic_id where k.city_id=c.id) as requests,
      (select max(t.last_run_at) from discovery_targets t where t.city_id=c.id) as last_run
    from cities c where c.province='ON'`;
  const byKey = new Map(cityRows.map((c) => [cityKey(c.name), c]));
  const allCities = [
    ...cityRows,
    ...ONTARIO_MUNICIPALITIES.filter((n) => !byKey.has(cityKey(n))).map((name) => ({ name, active: false, clinics: 0, requests: 0, last_run: null })),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const onCities = allCities.filter((c) => c.active);
  const requested = allCities.filter((c) => !c.active && c.requests > 0);
  const offCities = allCities.filter((c) => !c.active && c.requests === 0);
  const sectorCount = sectors.filter((x) => x.active).length;
  const capToday = warmupCapForDate(s, localDate(new Date()));
  const callSetup = callsReady();
  const appUrl = env().APP_URL.replace(/\/$/, "");
  const ourNumber = env().TWILIO_PHONE_NUMBER;
  const offer = switchesFrom(s);

  return (
    <div className="stack">
      <h1>Settings</h1>
      <p className="small" style={{ margin: 0 }}>
        <a href="/portal/settings/optouts">Crawler opt-outs</a>: sites that asked our crawler to stay away, what that stops, and how one is lifted.
      </p>

      <section className="card stack" aria-labelledby="kill-h">
        <h2 id="kill-h">Kill switch</h2>
        <p>{s.kill_switch ? "On: nothing is sent." : "Off: sending follows the rules below."}</p>
        <form action={setKillSwitchAction.bind(null, !s.kill_switch)}>
          <button className={s.kill_switch ? "btn" : "btn btn-danger"}>
            {s.kill_switch ? "Turn kill switch off" : "Stop all sending now"}
          </button>
        </form>
        {s.auto_paused && (
          <form action={clearAutoPauseAction}>
            <p>Auto-paused: {s.auto_pause_reason}</p>
            <button className="btn">Clear auto-pause</button>
          </form>
        )}
        {s.pipeline_paused_for_spend && (
          <p className="small">
            The pipeline is paused because today&apos;s Claude spend reached the cap. It resumes automatically
            tomorrow (Toronto time), or now if you raise the cap below.
          </p>
        )}
      </section>

      <section className="card stack" aria-labelledby="modes-h">
        <h2 id="modes-h">Approval mode per message type</h2>
        <p className="small muted">
          Changing a mode affects new items only. Items already queued stay until you act on them. Payment receipts
          and unsubscribe confirmations are always automatic. The verification gate holds flagged items in both modes.
        </p>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Type</th>
                <th>Mode</th>
                <th>First N still reviewed</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {MODE_TYPES.map(({ type, label }) => {
                const m = modes.find((x) => x.type === type);
                const left = m && m.mode === "AUTO" ? Math.max(0, m.review_first_n - m.auto_created_count) : null;
                return (
                  <tr key={type}>
                    <td>
                      {label}
                      {left !== null && left > 0 ? <div className="small muted">{left} more will come to you</div> : null}
                    </td>
                    <td colSpan={3}>
                      <form action={setModeAction.bind(null, type)} className="row">
                        <label className="sr-only" htmlFor={`mode-${type}`}>Mode for {label}</label>
                        <select id={`mode-${type}`} name="mode" defaultValue={m?.mode ?? "REVIEW"} style={{ width: 130 }}>
                          <option value="REVIEW">REVIEW</option>
                          <option value="AUTO">AUTO</option>
                        </select>
                        <label className="sr-only" htmlFor={`n-${type}`}>First N reviewed</label>
                        <input id={`n-${type}`} name="review_first_n" type="number" min={0} max={1000}
                          defaultValue={m?.review_first_n ?? s.auto_review_first_n} style={{ width: 100 }} />
                        <button className="btn">Save</button>
                      </form>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card stack" aria-labelledby="send-h">
        <h2 id="send-h">Sending</h2>
        <p className="small">
          Warm-up cap today: <strong>{capToday}</strong> per day (starts at {s.warmup_start_per_day}, +{s.warmup_step_per_week} per week, ceiling {s.warmup_ceiling}).
          DNS verified: <strong>{s.dns_verified ? "yes" : "no (sending refused)"}</strong>.
        </p>
        {dns ? (
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            <li>SPF: {dns.spf.ok ? "found" : "missing"} ({dns.spf.detail})</li>
            <li>DKIM: {dns.dkim.ok ? "found" : "missing"} ({dns.dkim.detail})</li>
            <li>DMARC: {dns.dmarc.ok ? "found" : "missing"} ({dns.dmarc.detail})</li>
            <li className="muted">Checked {new Date(dns.checkedAt).toLocaleString("en-CA", { timeZone: "America/Toronto" })} for {dns.domain}</li>
          </ul>
        ) : (
          <p className="small muted">The sending domain has not been checked yet.</p>
        )}
        <form action={checkDnsAction}>
          <button className="btn">Check DNS now</button>
        </form>
        <form action={saveSendingAction} className="stack">
          <div className="row">
            <div>
              <label htmlFor="warm">Warm-up start date</label>
              <input id="warm" name="warmup_start_date" type="text" placeholder="YYYY-MM-DD" defaultValue={s.warmup_start_date ?? ""} />
            </div>
            <div>
              <label htmlFor="cap">Daily cap override (lower only)</label>
              <input id="cap" name="daily_cap_override" type="number" min={0} max={40} defaultValue={s.daily_cap_override ?? ""} />
            </div>
          </div>
          <div className="row">
            <div>
              <label htmlFor="ws">Sending hours start (Toronto)</label>
              <input id="ws" name="send_window_start" type="time" defaultValue={s.send_window_start} />
            </div>
            <div>
              <label htmlFor="we">Sending hours end</label>
              <input id="we" name="send_window_end" type="time" defaultValue={s.send_window_end} />
            </div>
          </div>
          <div className="row">
            <div>
              <label htmlFor="spend">Daily API spend cap, all paid APIs (USD)</label>
              <input id="spend" name="claude_daily_spend_cap_usd" type="number" min={0} step="0.01" defaultValue={s.claude_daily_spend_cap_usd} />
            </div>
            <div>
              <label htmlFor="firstn">Default first N reviewed when switching to AUTO</label>
              <input id="firstn" name="auto_review_first_n" type="number" min={0} defaultValue={s.auto_review_first_n} />
            </div>
          </div>
          <div className="row">
            <div>
              <label htmlFor="ppm">Monthly plans: new answer pages per month</label>
              <input id="ppm" name="pages_per_month" type="number" min={0} max={20} defaultValue={s.pages_per_month} />
            </div>
            <div>
              <label htmlFor="cap2">Site test page cap per site</label>
              <input id="cap2" name="crawl_page_cap" type="number" min={5} max={200} defaultValue={s.crawl_page_cap} />
            </div>
            <div>
              <label htmlFor="dpd">Discovery searches per business day</label>
              <input id="dpd" name="discovery_targets_per_day" type="number" min={0} max={30} defaultValue={s.discovery_targets_per_day} />
            </div>
            <div>
              <label htmlFor="cache">Speed results cache (days)</label>
              <input id="cache" name="api_cache_days" type="number" min={1} max={30} defaultValue={s.api_cache_days} />
            </div>
          </div>
          <button className="btn btn-primary">Save settings</button>
        </form>
      </section>

      <section className="card stack" aria-labelledby="offer-h">
        <h2 id="offer-h">The offer</h2>
        <p className="small muted">
          The plans, prices and wording are defined once, in <code>src/lib/offer.ts</code>; the website, the reports, the emails, checkout and
          the phone assistant all read them. Here you choose what is stated right now. A promise is made, on any of them, only while it is
          ticked: tick one when the work behind it is in place.
        </p>
        <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
          {TIER_ORDER.map((k) => <li key={k}><strong>{TIERS[k].name}</strong>: {priceText(k)}, {termText(k)}</li>)}
        </ul>
        <form action={saveOfferSwitchesAction} className="stack">
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend><strong>Promises we state</strong></legend>
            {PROMISE_ORDER.map((k) => (
              <label key={k} htmlFor={`promise-${k}`} style={{ display: "flex", gap: 10, alignItems: "flex-start", minHeight: 44 }}>
                <input id={`promise-${k}`} type="checkbox" name="promise" value={k} defaultChecked={offer.promises.includes(k)} style={{ marginTop: 4 }} />
                <span><strong>{PROMISES[k].title}.</strong> {PROMISES[k].text}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend><strong>What we offer (the five pillars)</strong></legend>
            {PILLAR_ORDER.map((k) => (
              <label key={k} htmlFor={`pillar-${k}`} style={{ display: "flex", gap: 10, alignItems: "flex-start", minHeight: 44 }}>
                <input id={`pillar-${k}`} type="checkbox" name="pillar" value={k} defaultChecked={offer.pillars.includes(k)} style={{ marginTop: 4 }} />
                <span><strong>{PILLARS[k].title}.</strong> {PILLARS[k].text}</span>
              </label>
            ))}
          </fieldset>
          <button className="btn">Save what we state</button>
        </form>
      </section>

      <section className="card stack" aria-labelledby="calls-h">
        <h2 id="calls-h">Phone calls</h2>
        <p className="small muted">
          The assistant explains a clinic&apos;s report by phone and answers questions about the paid options. It only calls a number a
          clinic asked us to call (on its report page, or a request you record on the clinic&apos;s page), and it answers calls to our
          number. There is no cold calling, by the assistant or by a person: nobody phones or faxes a clinic that did not ask. A sales call
          with a synthesized voice needs the express consent of the person called (CRTC Unsolicited Telecommunications Rules), also when a
          business is called, and Part III s. 28 of the same rules bars telemarketing to healthcare facilities, which may cover clinics.
          Until a lawyer has reviewed that, every call out, yours included, needs a stored request for the number, and no setting turns
          the check off.
        </p>
        <p>
          Calls are <strong>{s.calls_enabled ? "on" : "off"}</strong>.{" "}
          {callSetup.ok ? "Set up: yes." : `Not set up yet: ${callSetup.missing.join("; ")}.`}{" "}
          {dry ? "Dry run: no call is placed; calls to our number are still answered once calls are on." : ""}
        </p>
        <form action={setCallsEnabledAction.bind(null, !s.calls_enabled)}>
          <button className={s.calls_enabled ? "btn" : "btn btn-primary"}>{s.calls_enabled ? "Turn calls off" : "Turn calls on"}</button>
        </form>
        <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
          <li>Calling hours: {callingHours(s)} (the sending hours above). Two attempts at most per request.</li>
          <li>Our number: {ourNumber ? displayPhone(ourNumber) : "not set (TWILIO_PHONE_NUMBER)"}</li>
          <li>In Twilio, on that number, set &ldquo;A call comes in&rdquo; to POST <code>{appUrl}/api/voice/incoming</code></li>
          <li>and &ldquo;Call status changes&rdquo; to POST <code>{appUrl}/api/voice/incoming/status</code></li>
        </ul>
        <form action={saveCallSettingsAction} className="stack">
          <div className="row">
            <div>
              <label htmlFor="ccap">Calls placed per day, at most</label>
              <input id="ccap" name="calls_daily_cap" type="number" min={0} max={200} defaultValue={s.calls_daily_cap} />
            </div>
            <div>
              <label htmlFor="cmax">Longest call (minutes)</label>
              <input id="cmax" name="call_max_minutes" type="number" min={3} max={30} defaultValue={s.call_max_minutes} />
            </div>
            <div>
              <label htmlFor="creq">Call requests per report per day</label>
              <input id="creq" name="call_requests_per_report_per_day" type="number" min={1} max={10} defaultValue={s.call_requests_per_report_per_day} />
            </div>
            <div>
              <label htmlFor="cvoice">Voice</label>
              <select id="cvoice" name="call_voice" defaultValue={resolveVoice(s.call_voice)}>
                {CALL_VOICES.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
              </select>
            </div>
          </div>
          <p className="small muted">
            The voice changes on the next call. Whichever you choose, the assistant says at the start of every call that it is an AI
            assistant. To hear one, save it and phone our number.
          </p>
          <div className="row">
            <div>
              <label htmlFor="crelay">Real-time voice</label>
              <select id="crelay" name="call_relay" defaultValue={s.call_relay ?? "off"}>
                <option value="off">Off: every call uses the standard line</option>
                <option value="listed">Only calls to or from the numbers listed</option>
                <option value="all">Every call</option>
              </select>
            </div>
            <div>
              <label htmlFor="crelaynums">Numbers to try it on</label>
              <textarea id="crelaynums" name="call_relay_numbers" rows={2} defaultValue={(s.call_relay_numbers ?? []).map(displayPhone).join("\n")} />
            </div>
          </div>
          <p className="small muted">
            With real-time voice the assistant answers sooner and stops when the caller talks over it. It says and checks exactly
            the same things as on the standard line. If its connection fails during a call, the call carries on over the standard
            line. Try it on your own number first, then compare the two by phoning our number.
          </p>
          <button className="btn">Save call settings</button>
        </form>
      </section>

      <section className="card stack" aria-labelledby="live-h">
        <h2 id="live-h">Live or dry run</h2>
        <p>
          Currently: <strong>{dry ? "dry run" : "live"}</strong>. Going live needs DRY_RUN=0 in the environment, owner
          details filled in{owner.ok ? "" : ` (missing: ${owner.missing.join(", ")})`}, DNS verified, and this switch.
        </p>
        <form action={setLiveAction.bind(null, !s.live_enabled)}>
          <button className="btn">{s.live_enabled ? "Switch back to dry run" : "Enable live mode"}</button>
        </form>
      </section>

      <section className="card stack" aria-labelledby="cities-h">
        <h2 id="cities-h">Cities</h2>
        <p className="small muted">
          A city that is on is searched for new clinics once a month in each of the {sectorCount} sectors, {s.discovery_targets_per_day} searches
          per business day across all cities. Each city adds roughly $15 to $25 a month in Google Places and Claude costs.
          Turning a city off stops new searches there; clinics already found, reports and paid work carry on.
        </p>
        <form action={addCitiesAction} className="stack" style={{ gap: 8 }}>
          <label htmlFor="add-cities" style={{ fontWeight: 600 }}>Add cities</label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input id="add-cities" name="cities" list="ontario-cities" autoComplete="off" required
                   placeholder="Oakville, Burlington, North York" style={{ flex: "1 1 260px" }} />
            <button className="btn btn-primary">Turn on</button>
          </div>
          <datalist id="ontario-cities">
            {offCities.concat(requested).map((c) => <option key={c.name} value={c.name} />)}
          </datalist>
          <p className="small muted" style={{ margin: 0 }}>
            Type one or several, separated by commas. Suggestions appear as you type. A neighbourhood such as North York or Scarborough works too.
          </p>
          {cityMsg && <p className="small" role="status" style={{ margin: 0 }}><strong>{cityMsg}</strong></p>}
        </form>
        <h3 style={{ margin: 0 }}>On ({onCities.length})</h3>
        {onCities.length ? (
          <div className="table-scroll">
            <table>
              <thead><tr><th>City</th><th>Clinics found</th><th>Last search</th><th></th></tr></thead>
              <tbody>
                {onCities.map((c) => (
                  <tr key={c.name}>
                    <td>{c.name}</td>
                    <td>{c.clinics}</td>
                    <td className="small">{c.last_run ? new Date(c.last_run).toLocaleDateString("en-CA") : "not yet"}</td>
                    <td>
                      <form action={setCityActiveAction.bind(null, c.name, false)}><button className="btn">Turn off</button></form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="small">No city is on.</p>}
        {requested.length > 0 && (
          <>
            <h3 style={{ margin: 0 }}>Asked for by clinics, not searched yet ({requested.length})</h3>
            <p className="small muted">A clinic here asked for its free report. Only that clinic was tested; the city is not searched until you turn it on.</p>
            <div className="table-scroll">
              <table>
                <thead><tr><th>City</th><th>Requests</th><th>Clinics</th><th></th></tr></thead>
                <tbody>
                  {requested.map((c) => (
                    <tr key={c.name}>
                      <td>{c.name}</td>
                      <td>{c.requests}</td>
                      <td>{c.clinics}</td>
                      <td><form action={setCityActiveAction.bind(null, c.name, true)}><button className="btn btn-primary">Turn on</button></form></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <details>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>All other Ontario cities and towns ({offCities.length}), off</summary>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
            {offCities.map((c) => (
              <form key={c.name} action={setCityActiveAction.bind(null, c.name, true)}>
                <button className="btn" title={`Turn on ${c.name}`}>{c.name}{c.clinics ? ` (${c.clinics})` : ""} · Turn on</button>
              </form>
            ))}
          </div>
        </details>
      </section>

      <section className="card stack" aria-labelledby="targets-h">
        <h2 id="targets-h">Sectors and cities</h2>
        <div className="table-scroll">
          <table>
            <thead><tr><th>City</th><th>Sector</th><th>Last discovery</th><th>Active</th></tr></thead>
            <tbody>
              {targets.map((t) => (
                <tr key={t.id as number}>
                  <td>{t.city as string}</td>
                  <td>{t.sector as string}</td>
                  <td className="small">{t.last_run_at ? new Date(t.last_run_at as Date).toLocaleDateString("en-CA") : "never"}</td>
                  <td>
                    <form action={toggleTargetAction.bind(null, t.id as number, !t.active)}>
                      <button className="btn">{t.active ? "On" : "Off"}</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <form action={saveCityAction} className="row">
          <div><label htmlFor="cname">Add city</label><input id="cname" name="name" type="text" required /></div>
          <div><label htmlFor="clat">Lat</label><input id="clat" name="lat" type="number" step="any" style={{ width: 120 }} /></div>
          <div><label htmlFor="clng">Lng</label><input id="clng" name="lng" type="number" step="any" style={{ width: 120 }} /></div>
          <div><label htmlFor="crad">Radius m</label><input id="crad" name="radius_m" type="number" defaultValue={15000} style={{ width: 120 }} /></div>
          <button className="btn">Add city</button>
        </form>
        <details>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>Add or edit a sector</summary>
          <form action={saveSectorAction} className="stack">
            <div><label htmlFor="sslug">Slug</label><input id="sslug" name="slug" type="text" required /></div>
            <div><label htmlFor="sname">Name</label><input id="sname" name="name" type="text" required /></div>
            <div><label htmlFor="snoun">What patients call it</label><input id="snoun" name="patient_noun" type="text" required /></div>
            <div><label htmlFor="squery">Places search (with {"{city}"})</label><input id="squery" name="places_query" type="text" required /></div>
            <div><label htmlFor="sreg">Regulator line</label><input id="sreg" name="regulator_note" type="text" required /></div>
            <button className="btn">Save sector</button>
          </form>
        </details>
      </section>

      <section className="card stack" aria-labelledby="q-h">
        <h2 id="q-h">Question sets</h2>
        <p className="small muted">Five or six questions per sector, written the way a patient asks. Use {"{city}"}. Saving creates a new version; monthly retests keep the version a clinic started with.</p>
        {sectors.map((sec) => {
          const qs = qsets.find((q) => q.sector_id === sec.id);
          return (
            <form key={sec.id as number} action={saveQuestionsAction.bind(null, sec.id as number)} className="stack">
              <label htmlFor={`q-${sec.id}`}>{sec.name as string} (version {(qs?.version as number) ?? 0})</label>
              <textarea id={`q-${sec.id}`} name="questions" rows={7} defaultValue={((qs?.questions as string[]) ?? []).join("\n")} />
              <button className="btn">Save questions</button>
            </form>
          );
        })}
      </section>
    </div>
  );
}
