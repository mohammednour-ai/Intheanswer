"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOwner } from "@/lib/auth";
import { optOutSite, reEnableSite } from "@/lib/optouts";

const back = (kind: "ok" | "bad", message: string) => `/portal/settings/optouts?${kind}=${encodeURIComponent(message.slice(0, 300))}`;

/** The owner records an opt-out that reached us another way (an email, a call). The same things happen as for the form. */
export async function addOptOutAction(form: FormData) {
  const owner = await requireOwner();
  const r = await optOutSite({
    website: String(form.get("website") ?? ""),
    email: String(form.get("email") ?? ""),
    note: String(form.get("note") ?? ""),
    source: form.get("how") === "email" ? "email" : "owner",
    actor: owner.email,
  });
  revalidatePath("/portal/settings/optouts");
  redirect(
    r.outcome === "opted_out" ? back("ok", `${r.domain} is opted out. Clinics closed: ${r.clinics?.length ?? 0}. Its recordings and clips are being deleted.`)
    : r.outcome === "already" ? back("ok", `${r.domain} was already opted out. What an opt-out stops was applied again.`)
    : r.outcome === "needs_owner" ? back("bad", `${r.domain} is an address shared by many sites. Enter the clinic's own address there, for example name.${r.domain}.`)
    : r.outcome === "own_site" ? back("bad", "That is our own site.")
    : back("bad", "That is not a website address."),
  );
}

/** Lift an opt-out: only on a request from an address at that domain. */
export async function reEnableAction(domain: string, form: FormData) {
  const owner = await requireOwner();
  const r = await reEnableSite({ domain, requestedBy: String(form.get("requested_by") ?? ""), actorEmail: owner.email });
  revalidatePath("/portal/settings/optouts");
  redirect(back(r.ok ? "ok" : "bad", r.message));
}
