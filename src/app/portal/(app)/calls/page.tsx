import Link from "next/link";
import { requireOwner } from "@/lib/auth";
import { getSettings, effectiveDryRun } from "@/lib/settings";
import { COPILOT_NAME, VOICE_NAME, copilotAvatarSvg } from "@/lib/brand";
import { planName } from "@/lib/offer";
import { listCalls, listCallSuppressions, turnsFor, type CallListItem } from "@/lib/calls/queries";
import { CONSENT_VALID_DAYS, callsReady } from "@/lib/calls/rules";
import { OWNER_SOURCES } from "@/lib/calls/request";
import { displayPhone } from "@/lib/calls/phone";
import { listCallbacks, listRefusals, type CallbackItem } from "@/lib/calls/callbacks";
import { briefText } from "@/lib/calls/brief";
import { addCallSuppressionAction, cancelCallAction, finishCallbackAction, startCallbackAction } from "./actions";

const STATUS: Record<string, { t: string; cls: string }> = {
  queued: { t: "Queued", cls: "pill-blue" },
  dialing: { t: "Dialling", cls: "pill-blue" },
  in_progress: { t: "On the call", cls: "pill-blue" },
  completed: { t: "Completed", cls: "pill-ok" },
  no_answer: { t: "No answer", cls: "" },
  busy: { t: "Busy", cls: "" },
  voicemail: { t: "Answering machine", cls: "" },
  failed: { t: "Failed", cls: "pill-bad" },
  cancelled: { t: "Cancelled", cls: "" },
  blocked: { t: "Not placed", cls: "pill-warn" },
};

const STAGE: Record<string, string> = {
  opening: "the opening", role: "who is on the line", facts: "the clinic's results", discovery: "discovery", bridge: "what we would do",
  reassurance: "reassurance", offer: "the offer", close: "the close",
};
const PAIN: Record<string, string> = {
  missed_calls: "missed calls", old_website: "an old website", reviews: "reviews", too_many_vendors: "too many suppliers", not_in_ai_answers: "not in AI answers",
};
const CHOICE: Record<string, string> = { start_now: "start now", think_it_over: "think it over", talk_to_person: "talk to a person" };

const OUTCOME: Record<string, string> = {
  interested: "Interested",
  wants_person: "Wants a person",
  asked_questions: "Asked questions",
  not_interested: "Not interested",
  no_contact_wanted: "Asked for no contact",
  no_conversation: "Nobody spoke",
  spoke: "Spoke with them",
  wrong_number: "Wrong number",
  unavailable: "Assistant was off",
  dry_run: "Dry run",
  other: "Other",
};

const when = (d: Date | null) => (d ? new Date(d).toLocaleString("en-CA", { timeZone: "America/Toronto", dateStyle: "medium", timeStyle: "short" }) : "");

function consentLine(c: CallListItem): string {
  if (c.direction === "inbound") return "They phoned us.";
  if (!c.consent_source) return "No request on record.";
  if (c.consent_source === "web_form") return `Asked for on the report page, ${when(c.consent_at)}.`;
  if (c.consent_source === "call") return `Asked for on a call with the assistant, ${when(c.consent_at)}.`;
  if (c.consent_source === "quote_form") return `Asked for on the quote page, ${when(c.consent_at)}.`;
  const how = OWNER_SOURCES[c.consent_source as keyof typeof OWNER_SOURCES] ?? c.consent_source;
  return `The clinic ${how} (${when(c.consent_at)}). Your note: ${c.consent_note ?? ""}`;
}

/** How a request for a person's call came to be stored, in one line. */
function askedLine(k: CallbackItem): string {
  const how =
    k.source === "call" ? "Asked for on a call with the assistant"
    : k.source === "quote_form" ? "Left a number on the quote page"
    : `The clinic ${OWNER_SOURCES[k.source as keyof typeof OWNER_SOURCES] ?? k.source} (recorded by you)`;
  return `${how}, ${when(k.granted_at)}.${k.note ? ` ${k.note}` : ""}`;
}

export default async function CallsPage(props: PageProps<"/portal/calls">) {
  await requireOwner();
  const sp = await props.searchParams;
  const s = await getSettings();
  const dry = await effectiveDryRun(s);
  const ready = callsReady();
  const calls = await listCalls();
  const turns = await turnsFor(calls.map((c) => c.id));
  const dnc = await listCallSuppressions();
  const callbacks = await listCallbacks();
  const refusals = await listRefusals();
  const refusedWhy = sp.cb === "refused" && typeof sp.why === "string" ? sp.why.slice(0, 300) : null;

  return (
    <section className="stack">
      <div className="row" style={{ alignItems: "center" }}>
        <span dangerouslySetInnerHTML={{ __html: copilotAvatarSvg({ size: 32, label: `${COPILOT_NAME} (AI)` }) }} />
        <h1 style={{ margin: 0 }}>Calls</h1>
      </div>
      <p className="muted">
        {VOICE_NAME}, the phone voice of {COPILOT_NAME}, explains a clinic&apos;s report by phone and answers questions about the paid options. It only calls a number a
        clinic asked us to call, and it answers calls made to our number. Every call is transcribed and checked afterwards against the
        report it was given.
      </p>
      <p className="small">
        <strong>Nobody phones a clinic that did not ask.</strong> That holds for {VOICE_NAME}, for you and for anyone working for you: every call out needs a
        stored request for that number, and the check that enforces it cannot be switched off. There is no call list and no first contact by phone.
      </p>
      <p className="small">
        Calls are <strong>{s.calls_enabled ? "on" : "off"}</strong>
        {ready.ok ? "" : ` · not set up yet: ${ready.missing.join("; ")}`}
        {dry ? " · dry run: no call is placed" : ""} · <Link href="/portal/settings#calls-h">Settings</Link>
      </p>

      <section className="card stack" aria-labelledby="callbacks-h">
        <h2 id="callbacks-h" style={{ fontSize: "1.1rem", margin: 0 }}>Call backs you were asked for ({callbacks.length})</h2>
        <p className="small muted" style={{ margin: 0 }}>
          A clinic lands here when it asked for a person to call: on a call with {VOICE_NAME}, on the quote page, or in a way you recorded on its page.
          The number is shown once the check has passed, with the facts of its report. A request is good for {CONSENT_VALID_DAYS} days.
        </p>
        {refusedWhy ? <p className="pill pill-bad" role="alert">Not allowed: {refusedWhy}. Nothing was dialled, and the refusal is kept below.</p> : null}
        {callbacks.length === 0 ? <p className="small muted" style={{ margin: 0 }}>None waiting.</p> : (
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }} className="stack">
            {callbacks.map((k) => (
              <li key={k.consent_id} className="stack" style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
                <div>
                  <strong>{k.clinic_id ? <Link href={`/portal/clinic/${k.clinic_id}`}>{k.clinic_name ?? "Clinic"}</Link> : "Caller not matched to a clinic"}</strong>
                  {k.contact_name ? ` · ask for ${k.contact_name}` : ""}
                  {k.attempts > 0 && !k.live ? <span className="small muted"> · tried {k.attempts} time(s)</span> : null}
                </div>
                <div className="small">{askedLine(k)}</div>
                {k.live ? (
                  <>
                    <p style={{ margin: 0 }}>
                      Call <a href={`tel:${k.live.phone}`}><strong>{displayPhone(k.live.phone)}</strong></a> now. Started {when(k.live.started_at)}.
                    </p>
                    <details open>
                      <summary style={{ cursor: "pointer", fontWeight: 600, minHeight: 44, display: "flex", alignItems: "center" }}>Call brief: the facts of this clinic&apos;s report</summary>
                      {k.live.brief
                        ? <pre className="small" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", margin: 0 }}>{briefText(k.live.brief)}</pre>
                        : <p className="small muted" style={{ margin: 0 }}>There is no verified report for this clinic, so there are no facts to state. Listen, and follow up in writing.</p>}
                    </details>
                    <form action={finishCallbackAction.bind(null, k.live.call_id)} className="stack">
                      <div><label htmlFor={`cb-note-${k.consent_id}`}>What was said (optional)</label><input id={`cb-note-${k.consent_id}`} name="note" type="text" maxLength={1000} /></div>
                      <div className="row">
                        <button className="btn btn-primary" name="outcome" value="spoke">Spoke with them</button>
                        <button className="btn" name="outcome" value="no_answer">No answer</button>
                        <button className="btn" name="outcome" value="do_not_call">Asked not to be called</button>
                      </div>
                    </form>
                  </>
                ) : (
                  <form action={startCallbackAction.bind(null, k.consent_id)}>
                    <button className="btn btn-primary">Check and show the number</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {calls.length === 0 ? (
        <p className="muted">No calls yet. A call appears here when a clinic asks for one on its report page, when you schedule one from a clinic&apos;s page, or when someone phones our number.</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0 }} className="stack">
          {calls.map((c) => {
            const st = STATUS[c.status] ?? { t: c.status, cls: "" };
            const lines = turns.get(c.id) ?? [];
            const sig = c.signals as {
              handoff?: string[]; email_links?: string; do_not_call?: boolean; do_not_contact?: boolean; guard_blocks?: number; identified_by?: string;
              stage?: string; pains?: string[]; plan?: string; choice?: string; sent?: string[]; summary_wanted?: boolean; follow_up_ok?: boolean;
              not_decision_maker?: boolean; playbook_blocks?: number; numbers_cut?: number; callback?: string;
            };
            const went = [
              sig.stage ? `Reached: ${STAGE[sig.stage] ?? sig.stage}` : "",
              sig.pains?.length ? `Their words pointed to: ${sig.pains.map((p) => PAIN[p] ?? p).join(", ")}` : "",
              sig.plan ? `Plan discussed: ${planName(sig.plan)}` : "",
              sig.choice ? `They chose: ${CHOICE[sig.choice] ?? sig.choice}` : "",
            ].filter(Boolean);
            return (
              <li key={c.id} id={`call-${c.id}`} className="card stack">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <strong>
                    {c.clinic_id ? <Link href={`/portal/clinic/${c.clinic_id}`}>{c.clinic_name ?? "Clinic"}</Link> : "Caller not matched to a clinic"}
                  </strong>
                  <span>
                    <span className="pill">{c.direction === "inbound" ? "They called" : c.placed_by === "person" ? "You called back" : "We called"}</span>{" "}
                    <span className={`pill ${st.cls}`}>{st.t}</span>{" "}
                    {c.outcome ? <span className="pill">{OUTCOME[c.outcome] ?? c.outcome.replace(/_/g, " ")}</span> : null}
                    {c.dry_run && c.direction === "outbound" && c.status === "completed" ? <span className="pill pill-warn">Dry run</span> : null}
                    {c.is_test ? <span className="pill pill-warn">Test call: ours, not a clinic</span> : null}
                  </span>
                </div>
                <div className="small muted">
                  {displayPhone(c.phone)}{c.contact_name ? ` · ${c.contact_name}` : ""} · {when(c.started_at ?? c.scheduled_for ?? c.created_at)}
                  {c.duration_seconds ? ` · ${Math.ceil(c.duration_seconds / 60)} min` : ""}
                  {c.attempts > 1 ? ` · attempt ${c.attempts}` : ""}
                </div>
                <div className="small">{consentLine(c)}</div>
                {c.summary ? <p style={{ margin: 0 }}>{c.summary}</p> : null}
                {c.last_error && c.status !== "completed" ? <p className="small muted" style={{ margin: 0 }}>{c.last_error}</p> : null}
                {went.length ? <p className="small" style={{ margin: 0 }}>{went.join(" · ")}</p> : null}
                {(sig.handoff?.length || sig.email_links || sig.do_not_call || sig.do_not_contact || sig.identified_by === "name" || sig.sent?.length || sig.summary_wanted || sig.follow_up_ok || sig.not_decision_maker || sig.playbook_blocks || sig.numbers_cut || sig.callback) ? (
                  <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                    {sig.identified_by === "name" ? <li>The caller gave this clinic&apos;s name and confirmed it. That is their word only: no report code, and not a number we know.</li> : null}
                    {sig.not_decision_maker ? <li>The person on the call was not the owner or the manager: nothing was offered.</li> : null}
                    {(sig.handoff ?? []).map((h, i) => <li key={i}><strong>Needs you:</strong> {h}</li>)}
                    {(sig.sent ?? []).map((x) => <li key={x}>Emailed at their request, in fixed wording: {x.startsWith("checkout:") ? `the checkout link for ${planName(x.slice(9))}` : "the report and the plans"}.</li>)}
                    {sig.summary_wanted ? <li>A summary of the call was promised: it is written after the call and waits in the <Link href="/portal">queue</Link> for you.</li> : null}
                    {sig.follow_up_ok ? <li>Agreed to one follow-up email, three business days after the call. It waits in the queue for you.</li> : null}
                    {sig.callback === "requested" ? <li>Asked for a call back from a person: it is under &ldquo;Call backs you were asked for&rdquo; above.</li> : null}
                    {sig.callback === "no_number" ? <li>Asked for a call back, but the number they phoned from is not known. They were given your number and email.</li> : null}
                    {sig.numbers_cut ? <li>{sig.numbers_cut} sentence(s) in which the assistant put a number or a result in its own words were cut before they were spoken. Numbers are said only as fixed lines written from the stored report.</li> : null}
                    {sig.playbook_blocks ? <li>{sig.playbook_blocks} line(s) were stopped for going off the playbook (a service the caller had not asked about, or a second offer). The call went on.</li> : null}
                    {sig.email_links === "queued" ? <li>Asked for the links by email: a draft is in the <Link href="/portal">queue</Link>.</li> : null}
                    {sig.email_links === "no_address" ? <li>Asked for the links by email, but no address is on file.</li> : null}
                    {sig.do_not_call ? <li>Asked not to be called: the number is on the do-not-call list.</li> : null}
                    {sig.do_not_contact ? <li>Asked for no contact at all: the number and the clinic&apos;s addresses are suppressed.</li> : null}
                  </ul>
                ) : null}
                {c.review_flags?.length ? (
                  <div className="banner banner-warn" role="note" style={{ borderRadius: 8 }}>
                    <strong>To check: the assistant said something its report does not support.</strong>
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {c.review_flags.map((f, i) => <li key={i}><q>{f.said}</q> {f.issue}</li>)}
                    </ul>
                  </div>
                ) : null}
                {lines.length ? (
                  <details>
                    <summary style={{ cursor: "pointer", fontWeight: 600, minHeight: 44, display: "flex", alignItems: "center" }}>Transcript ({lines.length} lines)</summary>
                    <ol style={{ listStyle: "none", padding: 0, margin: 0 }} className="stack">
                      {lines.map((t) => (
                        <li key={t.seq} className="small" style={{ wordBreak: "break-word" }}>
                          <strong>{t.role === "agent" ? "Assistant" : t.role === "caller" ? "Caller" : "Note"}:</strong> {t.text}
                          {t.blocked_text ? (
                            <div className="muted">
                              Stopped before it was spoken ({t.flags.map((f) => f.message).join("; ")}): <q>{t.blocked_text}</q>
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  </details>
                ) : null}
                {c.status === "queued" ? (
                  <form action={cancelCallAction.bind(null, c.id)}>
                    <button className="btn">Cancel this call</button>
                  </form>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <section className="card stack" aria-labelledby="refused-h">
        <h2 id="refused-h" style={{ fontSize: "1.1rem", margin: 0 }}>Refused calls ({refusals.length})</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Every call out that the check stopped, whoever was about to make it. The number is not listed: it was not to be called.
        </p>
        {refusals.length ? (
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {refusals.map((r) => (
              <li key={r.id}>
                {when(r.at)} · {r.placed_by === "person" ? `a person (${r.actor ?? "unknown"})` : VOICE_NAME} ·{" "}
                {r.clinic_id ? <Link href={`/portal/clinic/${r.clinic_id}`}>{r.clinic_name ?? "clinic"}</Link> : "no clinic"} · {r.reason}
              </li>
            ))}
          </ul>
        ) : <p className="small muted" style={{ margin: 0 }}>None.</p>}
      </section>

      <section className="card stack" aria-labelledby="dnc-h">
        <h2 id="dnc-h" style={{ fontSize: "1.1rem", margin: 0 }}>Do-not-call list ({dnc.length})</h2>
        <p className="small muted" style={{ margin: 0 }}>
          A number lands here when someone tells the assistant not to call, or when it reaches a wrong number. It is never dialled again.
        </p>
        {sp.dnc === "invalid" ? <p className="pill pill-bad" role="alert">That is not a Canadian phone number.</p> : null}
        <form action={addCallSuppressionAction} className="row" style={{ alignItems: "flex-end" }}>
          <div><label htmlFor="dnc-phone">Add a number</label><input id="dnc-phone" name="phone" type="tel" required maxLength={24} /></div>
          <div style={{ flex: "1 1 200px" }}><label htmlFor="dnc-reason">Why</label><input id="dnc-reason" name="reason" type="text" maxLength={200} /></div>
          <button className="btn">Add</button>
        </form>
        {dnc.length ? (
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {dnc.map((d) => <li key={d.phone}>{displayPhone(d.phone)} · {d.reason} · {when(d.created_at)}</li>)}
          </ul>
        ) : null}
      </section>
    </section>
  );
}
