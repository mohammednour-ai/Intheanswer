import Link from "next/link";
import { requireOwner } from "@/lib/auth";
import { FORM_PER_VISITOR_PER_DAY, PURGE_WITHIN_DAYS, listOptOutEvents, listOptOuts, type OptOutEvent } from "@/lib/optouts";
import { addOptOutAction, reEnableAction } from "./actions";

export const dynamic = "force-dynamic";

const day = (d: Date | null) => (d ? new Date(d).toLocaleDateString("en-CA", { timeZone: "America/Toronto", dateStyle: "medium" }) : "");
const dayTime = (d: Date | null) => (d ? new Date(d).toLocaleString("en-CA", { timeZone: "America/Toronto", dateStyle: "medium", timeStyle: "short" }) : "");

const HOW: Record<string, string> = { form: "the form on the crawler page", owner: "recorded by you", email: "asked by email" };
const EVENT: Record<OptOutEvent["event"], string> = {
  opted_out: "Opted out",
  needs_owner: "Not applied: an address shared by many sites",
  over_limit: "Not applied: past the form's daily limit",
  re_enabled: "Opt-out lifted",
};

export default async function OptOutsPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireOwner();
  const sp = await props.searchParams;
  const rows = await listOptOuts();
  const events = await listOptOutEvents();
  const ok = typeof sp.ok === "string" ? sp.ok : null;
  const bad = typeof sp.bad === "string" ? sp.bad : null;

  return (
    <section className="stack">
      <p className="small"><Link href="/portal/settings">Settings</Link> / Crawler opt-outs</p>
      <h1 style={{ margin: 0 }}>Crawler opt-outs</h1>
      <p className="muted">
        A site lands here when someone uses the form on the <Link href="/bot">crawler page</Link>, or when you record a request below. It is honoured
        at once, with no verification. An opt-out stops every test of the site and all outreach to its clinics, and its recordings and clips are
        deleted within {PURGE_WITHIN_DAYS} days. A <code>Disallow</code> in a site&apos;s robots.txt is obeyed too, but is not listed here: it only keeps
        the crawler off the pages it names.
      </p>
      {ok ? <p className="pill pill-ok" role="status">{ok}</p> : null}
      {bad ? <p className="pill pill-bad" role="alert">{bad}</p> : null}

      <section className="card stack" aria-labelledby="standing-h">
        <h2 id="standing-h" style={{ fontSize: "1.1rem", margin: 0 }}>Standing opt-outs ({rows.length})</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Lifting one needs a request from an address at that domain: enter the address the request came from. Lifting lets the crawler read the
          site again and removes the email block this opt-out put on the domain. It does not reopen the clinic and it queues nothing: to
          contact the clinic again, that is a separate decision of yours.
        </p>
        {rows.length === 0 ? <p className="small muted" style={{ margin: 0 }}>None.</p> : (
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }} className="stack">
            {rows.map((o) => (
              <li key={o.domain} className="stack" style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
                <div>
                  <strong>{o.domain}</strong> · {day(o.created_at)} · {HOW[o.source] ?? o.source}
                  {o.email ? ` · address left: ${o.email}` : ""}
                </div>
                <div className="small">
                  Clinics closed: {o.clinics}.{" "}
                  {o.purged_at
                    ? `Recordings and clips deleted ${dayTime(o.purged_at)}${o.purge_note ? ` (${o.purge_note})` : ""}.`
                    : `Recordings and clips not deleted yet${o.purge_due_at ? `: due by ${day(o.purge_due_at)}` : ""}${o.purge_note ? `. Last try: ${o.purge_note}` : ""}.`}
                  {o.note ? ` Note: ${o.note}` : ""}
                </div>
                <form action={reEnableAction.bind(null, o.domain)} className="row" style={{ alignItems: "flex-end" }}>
                  <div style={{ flex: "1 1 260px" }}>
                    <label htmlFor={`from-${o.domain}`}>Address the request came from (must be at {o.domain})</label>
                    <input id={`from-${o.domain}`} name="requested_by" type="email" required maxLength={254} placeholder={`name@${o.domain}`} />
                  </div>
                  <button className="btn">Lift this opt-out</button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card stack" aria-labelledby="add-h">
        <h2 id="add-h" style={{ fontSize: "1.1rem", margin: 0 }}>Record an opt-out</h2>
        <p className="small muted" style={{ margin: 0 }}>
          For a request that reached you another way, or one the form did not apply. The same things happen at once as for the form.
        </p>
        <form action={addOptOutAction} className="stack">
          <div className="row">
            <div style={{ flex: "1 1 240px" }}><label htmlFor="oo-website">Website address</label><input id="oo-website" name="website" type="text" required maxLength={300} /></div>
            <div style={{ flex: "1 1 200px" }}><label htmlFor="oo-email">Who asked (email, optional)</label><input id="oo-email" name="email" type="email" maxLength={254} /></div>
            <div>
              <label htmlFor="oo-how">How</label>
              <select id="oo-how" name="how" defaultValue="owner">
                <option value="owner">Recorded by me</option>
                <option value="email">They asked by email</option>
              </select>
            </div>
          </div>
          <div><label htmlFor="oo-note">Note (optional)</label><input id="oo-note" name="note" type="text" maxLength={500} /></div>
          <button className="btn btn-primary">Opt this site out</button>
        </form>
      </section>

      <section className="card stack" aria-labelledby="log-h">
        <h2 id="log-h" style={{ fontSize: "1.1rem", margin: 0 }}>What happened lately</h2>
        <p className="small muted" style={{ margin: 0 }}>
          The form takes {FORM_PER_VISITOR_PER_DAY} sites a day from one visitor. A request past that, or one for an address shared by many sites, is
          kept here and not applied: record it above if it is right.
        </p>
        {events.length === 0 ? <p className="small muted" style={{ margin: 0 }}>Nothing yet.</p> : (
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {events.map((e) => (
              <li key={e.id}>
                {dayTime(e.at)} · <strong>{e.domain}</strong> · {EVENT[e.event] ?? e.event}
                {e.source ? ` (${HOW[e.source] ?? e.source})` : ""}
                {e.email ? ` · ${e.event === "re_enabled" ? "asked from" : "address left:"} ${e.email}` : ""}
                {e.actor ? ` · by ${e.actor}` : ""}
                {e.note ? ` · ${e.note}` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
