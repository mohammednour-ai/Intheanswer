"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOwner } from "@/lib/auth";
import { db } from "@/lib/db";
import { cancelCall, scheduleOwnerCall } from "@/lib/calls/request";
import { suppressPhone } from "@/lib/calls/rules";
import { dialAsPerson, finishPersonCall, type PersonOutcome } from "@/lib/calls/callbacks";
import { normalizeCanadianPhone } from "@/lib/calls/phone";
import { isCallVoice } from "@/lib/calls/voices";
import { relayNumbersFrom } from "@/lib/calls/relayConfig";

function num(v: FormDataEntryValue | null, min: number, max: number, fallback: number): number {
  const n = Number(v);
  return String(v ?? "").trim() !== "" && Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : fallback;
}

export async function setCallsEnabledAction(on: boolean) {
  await requireOwner();
  await db()`update app_settings set calls_enabled=${on}, updated_at=now() where id`;
  revalidatePath("/portal", "layout");
}

export async function saveCallSettingsAction(form: FormData) {
  await requireOwner();
  // only a voice from the list is stored; anything else leaves the default in place
  const voice = String(form.get("call_voice") ?? "");
  const relay = String(form.get("call_relay") ?? "off");
  await db()`update app_settings set calls_daily_cap=${num(form.get("calls_daily_cap"), 0, 200, 20)},
             call_max_minutes=${num(form.get("call_max_minutes"), 3, 30, 10)},
             call_requests_per_report_per_day=${num(form.get("call_requests_per_report_per_day"), 1, 10, 2)},
             call_voice=${isCallVoice(voice) ? voice : null},
             call_relay=${relay === "listed" || relay === "all" ? relay : "off"},
             call_relay_numbers=${relayNumbersFrom(String(form.get("call_relay_numbers") ?? ""))},
             updated_at=now() where id`;
  revalidatePath("/portal/settings");
}

export async function cancelCallAction(callId: string) {
  await requireOwner();
  await cancelCall(callId);
  revalidatePath("/portal/calls");
}

/** The owner records that a clinic asked to be called, and queues the call. */
export async function scheduleCallAction(clinicId: string, form: FormData) {
  const owner = await requireOwner();
  const r = await scheduleOwnerCall({
    clinicId,
    phone: String(form.get("phone") ?? ""),
    name: String(form.get("name") ?? ""),
    source: String(form.get("source") ?? ""),
    note: String(form.get("note") ?? ""),
    actorEmail: owner.email,
    caller: form.get("who") === "person" ? "person" : "agent",
  });
  revalidatePath("/portal/calls");
  redirect(`/portal/clinic/${clinicId}?call=${encodeURIComponent(r.message)}#phone-h`);
}

/**
 * The owner is about to phone a clinic back. The dial check runs first: the number is shown only
 * when a stored request for a person's call stands behind it. A refusal is kept and shown.
 */
export async function startCallbackAction(consentId: string) {
  const owner = await requireOwner();
  const r = await dialAsPerson({ consentId, actorEmail: owner.email });
  revalidatePath("/portal/calls");
  redirect(`/portal/calls?${r.ok ? "cb=started" : `cb=refused&why=${encodeURIComponent(r.reason)}`}#callbacks-h`);
}

/** How the call back went. "Asked not to be called" puts the number on the do-not-call list. */
export async function finishCallbackAction(callId: string, form: FormData) {
  await requireOwner();
  const outcome = String(form.get("outcome") ?? "");
  if (outcome === "spoke" || outcome === "no_answer" || outcome === "do_not_call") {
    await finishPersonCall(callId, outcome as PersonOutcome, String(form.get("note") ?? ""));
  }
  revalidatePath("/portal/calls");
  redirect(`/portal/calls#call-${callId}`);
}

export async function addCallSuppressionAction(form: FormData) {
  await requireOwner();
  const phone = normalizeCanadianPhone(String(form.get("phone") ?? ""));
  const reason = String(form.get("reason") ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || "added by the owner";
  if (phone) await suppressPhone(phone, reason, "owner");
  revalidatePath("/portal/calls");
  redirect(`/portal/calls?dnc=${phone ? "added" : "invalid"}#dnc-h`);
}
