"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { submitOptOutForm } from "@/lib/optouts";

/**
 * The opt-out form on the crawler page. An opt-out is honoured at once, with no
 * verification (src/lib/optouts.ts). The visitor is sent back to the page with
 * the same answer whatever was typed, so the form tells nothing about a site.
 */
export async function optOut(form: FormData) {
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "unknown";
  try {
    await submitOptOutForm({
      website: String(form.get("website") ?? ""),
      email: String(form.get("email") ?? ""),
      honeypot: String(form.get("ita_check_3b") ?? ""),
      ip,
    });
  } catch (e) {
    // The page still answers the same way; the error is ours to see and to fix.
    console.error("crawler opt-out form failed", e);
  }
  redirect("/bot?done=1#opt-out");
}
