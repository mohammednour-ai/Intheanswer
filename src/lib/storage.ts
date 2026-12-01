import fs from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { env } from "./env";

/**
 * Private file storage for report PDFs. Supabase Storage (private bucket) in
 * production; a local ./output folder when Supabase is not configured, in
 * development and tests only (production refuses to write to local disk).
 */
function supabaseAdmin() {
  const e = env();
  if (!e.NEXT_PUBLIC_SUPABASE_URL || !e.SUPABASE_SERVICE_ROLE_KEY) return null;
  return createClient(e.NEXT_PUBLIC_SUPABASE_URL, e.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
}

export async function putFile(key: string, data: Buffer, contentType: string): Promise<string> {
  const sb = supabaseAdmin();
  if (sb) {
    const { error } = await sb.storage.from(env().SUPABASE_STORAGE_BUCKET).upload(key, data, { contentType, upsert: true });
    if (error) throw new Error(`storage upload failed: ${error.message}`);
    return `supabase:${key}`;
  }
  // The local folder is for development only: on a serverless host the disk
  // is temporary and not shared, so a report saved there would silently vanish.
  if (env().NODE_ENV === "production") {
    throw new Error("report storage is not configured: set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (reports are not written to local disk in production)");
  }
  const file = path.join(process.cwd(), "output", key);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, data);
  return `local:${key}`;
}

export async function getFile(ref: string): Promise<Buffer | null> {
  const [kind, key] = [ref.slice(0, ref.indexOf(":")), ref.slice(ref.indexOf(":") + 1)];
  if (kind === "supabase") {
    const sb = supabaseAdmin();
    if (!sb) return null;
    const { data, error } = await sb.storage.from(env().SUPABASE_STORAGE_BUCKET).download(key);
    if (error || !data) return null;
    return Buffer.from(await data.arrayBuffer());
  }
  try {
    return await fs.readFile(path.join(process.cwd(), "output", key));
  } catch {
    return null;
  }
}

/** A local key must stay inside the output folder: no "..", no absolute path. */
function localPath(key: string): string {
  const root = path.join(process.cwd(), "output");
  const file = path.resolve(root, key);
  if (file !== root && !file.startsWith(root + path.sep)) throw new Error(`storage key "${key}" leaves the storage folder`);
  return file;
}

/**
 * Delete stored files by their references ("supabase:<key>" or "local:<key>").
 * A file that is already gone counts as deleted. Throws when the store refuses
 * or cannot be reached, so the caller can try again: a deletion that was
 * promised must not be reported as done when it was not.
 */
export async function deleteFiles(refs: string[]): Promise<number> {
  const supa: string[] = [];
  let n = 0;
  for (const ref of refs) {
    const i = ref.indexOf(":");
    const [kind, key] = [ref.slice(0, i), ref.slice(i + 1)];
    if (kind === "supabase") supa.push(key);
    else {
      await fs.rm(localPath(key), { force: true });
      n++;
    }
  }
  if (supa.length) {
    const sb = supabaseAdmin();
    if (!sb) throw new Error("storage is not configured: the files could not be deleted");
    for (let i = 0; i < supa.length; i += 500) {
      const batch = supa.slice(i, i + 500);
      const { error } = await sb.storage.from(env().SUPABASE_STORAGE_BUCKET).remove(batch);
      if (error) throw new Error(`storage delete failed: ${error.message}`);
      n += batch.length;
    }
  }
  return n;
}

/**
 * Delete everything stored under a folder key ("patient-test/<run id>"), in the
 * store that is configured. Used so that nothing of a run is left behind, also
 * files no row points to. Throws when the store refuses.
 */
export async function deleteFolder(prefix: string): Promise<number> {
  const folder = prefix.replace(/^\/+|\/+$/g, "");
  if (!folder || folder.includes("..")) throw new Error(`"${prefix}" is not a folder key`);
  const sb = supabaseAdmin();
  if (sb) {
    const bucket = sb.storage.from(env().SUPABASE_STORAGE_BUCKET);
    let n = 0;
    for (;;) {
      const { data, error } = await bucket.list(folder, { limit: 500 });
      if (error) throw new Error(`storage list failed: ${error.message}`);
      const keys = (data ?? []).filter((f) => f.id !== null).map((f) => `${folder}/${f.name}`);
      if (!keys.length) return n;
      const { error: gone } = await bucket.remove(keys);
      if (gone) throw new Error(`storage delete failed: ${gone.message}`);
      n += keys.length;
    }
  }
  const dir = localPath(folder);
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  await fs.rm(dir, { recursive: true, force: true });
  return names.length;
}
