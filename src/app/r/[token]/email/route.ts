import { type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { readResultsEmailForm, resultsEmailReturn, submitResultsEmail } from "@/lib/emails/resultsEmail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * What the "Email me my results" block on a report page posts to (src/lib/emails/resultsEmail.ts).
 * The visitor is sent back to the report, where the block shows the answer. The answer is the same
 * for every valid address, so the form does not tell whether an address could be written to.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return new Response("Not found", { status: 404 });
  // The same reports whose page shows the block: a clinic's own, verified, of a kind a clinic reads.
  const [r] = await db()<{ id: string; clinic_id: string; name: string; status: string }[]>`
    select r.id, r.clinic_id, coalesce(c.site_name, c.name) as name, c.status::text
    from reports r join clinics c on c.id = r.clinic_id
    where r.token=${token} and r.kind in ('teaser', 'monthly', 'retest', 'full') and coalesce(r.data->>'verified', 'true') <> 'false'`;
  if (!r) return new Response("Not found", { status: 404 });
  const form = await req.formData().catch(() => null);
  if (!form) return new Response("Bad request", { status: 400 });
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
  const res = await submitResultsEmail(
    { kind: "report", clinicId: r.clinic_id, clinicName: r.name, clinicStatus: r.status, reportId: r.id, pageUrl: `${env().APP_URL.replace(/\/$/, "")}/r/${token}` },
    readResultsEmailForm(form, ip),
  );
  return new Response(null, {
    status: 303,
    headers: { location: resultsEmailReturn(`/r/${token}`, res.state), "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}
