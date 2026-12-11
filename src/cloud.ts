// Track Builder accounts and cloud-saved courses (Supabase).
// Turned on only when the build has VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY;
// without them the app works as before, with no sign-in.
import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { deserialize, serialize } from "./io";
import type { Course } from "./model";

const URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

export const cloudEnabled = !!(URL && KEY);

export const supabase: SupabaseClient | null = cloudEnabled
  ? createClient(URL!, KEY!, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: "tb.auth" } })
  : null;

const BUCKET = "course-files";

export class CloudError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) { super(message); this.code = code; }
}

function sb(): SupabaseClient {
  if (!supabase) throw new CloudError("Cloud saving isn't set up in this build.");
  return supabase;
}

const friendly = (e: { message?: string; code?: string } | null | undefined, fallback: string) => {
  const m = e?.message ?? "";
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Can't reach the Track Builder server. Check your internet connection.";
  if (/JWT|session/i.test(m) && /expired|invalid/i.test(m)) return "Your sign-in has expired. Sign in again.";
  return m || fallback;
};

// ---------------------------------------------------------------- sign in

export async function getSession(): Promise<Session | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session;
}

export function onAuthChange(cb: (s: Session | null) => void): () => void {
  if (!supabase) return () => {};
  const { data } = supabase.auth.onAuthStateChange((_e, s) => cb(s));
  return () => data.subscription.unsubscribe();
}

/** Emails a 6-digit sign-in code (and a sign-in link). New emails get an account automatically. */
export async function sendSignInCode(email: string): Promise<void> {
  const web = typeof window !== "undefined" && /^https?:$/.test(location.protocol) && !("__TAURI_INTERNALS__" in window);
  const { error } = await sb().auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: true, emailRedirectTo: web ? location.origin : undefined } });
  if (error) {
    if (/rate|too many|seconds/i.test(error.message)) throw new CloudError("Too many sign-in emails. Wait a minute and try again.");
    throw new CloudError(friendly(error, "Couldn't send the sign-in email."));
  }
}

export async function verifySignInCode(email: string, code: string): Promise<Session> {
  const { data, error } = await sb().auth.verifyOtp({ email: email.trim(), token: code.replace(/\s+/g, ""), type: "email" });
  if (error || !data.session) throw new CloudError(/expired|invalid/i.test(error?.message ?? "") ? "That code is wrong or has expired. Check the latest email, or send a new code." : friendly(error, "Couldn't sign in."));
  return data.session;
}

export async function signOutCloud(): Promise<void> {
  await supabase?.auth.signOut();
}

export function displayName(s: Session | null): string {
  const u = s?.user;
  return (u?.user_metadata?.full_name as string | undefined) || u?.email || "";
}

// ---------------------------------------------------------------- courses

/** Which cloud course the open course was loaded from / last saved to. */
export interface CloudRef {
  id: string;
  version: number;
  ownerId: string;
  groupId: string | null;
}

export interface CloudCourseSummary {
  id: string;
  name: string;
  version: number;
  ownerId: string;
  ownerName: string;
  groupId: string | null;
  updatedAt: string;
}

export async function listCourses(): Promise<CloudCourseSummary[]> {
  const { data, error } = await sb()
    .from("courses")
    .select("id, name, version, owner_id, group_id, updated_at, owner:profiles!courses_owner_id_fkey(display_name, email)")
    .order("updated_at", { ascending: false })
    .limit(500);
  if (error) throw new CloudError(friendly(error, "Couldn't load your courses."));
  return (data ?? []).map((r) => {
    const owner = (Array.isArray(r.owner) ? r.owner[0] : r.owner) as { display_name?: string; email?: string } | null;
    return { id: r.id, name: r.name, version: r.version, ownerId: r.owner_id, ownerName: owner?.display_name || owner?.email || "", groupId: r.group_id, updatedAt: r.updated_at };
  });
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [head, b64] = dataUrl.split(",", 2);
  const mime = head.match(/data:([^;]+)/)?.[1] ?? "image/png";
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

const blobToDataUrl = (b: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result as string); r.onerror = () => rej(r.error); r.readAsDataURL(b); });

/** Background images go to storage, not into the course JSON. The file name is a hash of the image, so an unchanged image isn't uploaded again. */
async function courseData(course: Course, id: string): Promise<{ data: Record<string, unknown>; upload?: { path: string; blob: Blob } }> {
  const raw = JSON.parse(serialize(course)) as Record<string, unknown> & { image?: Record<string, unknown> | null };
  delete raw.app;
  const img = course.image;
  if (img?.dataUrl?.startsWith("data:")) {
    const blob = dataUrlToBlob(img.dataUrl);
    const ext = blob.type === "image/jpeg" ? "jpg" : blob.type === "image/webp" ? "webp" : "png";
    const path = `${id}/overlay-${(await sha256Hex(img.dataUrl)).slice(0, 24)}.${ext}`;
    raw.image = { ...raw.image, dataUrl: "", file: path };
    return { data: raw, upload: { path, blob } };
  }
  return { data: raw };
}

async function uploadIfNeeded(up: { path: string; blob: Blob } | undefined) {
  if (!up) return;
  const { error } = await sb().storage.from(BUCKET).upload(up.path, up.blob, { contentType: up.blob.type, upsert: false });
  if (error && !/exists|duplicate/i.test(error.message)) throw new CloudError(`The course was saved, but its background image didn't upload: ${error.message}`);
}

export interface Conflict { version: number; updatedAt: string; updatedBy: string }

export type SaveResult = { ok: true; ref: CloudRef } | { ok: false; conflict: Conflict };

/**
 * Saves the course to the signed-in account. With a ref it updates that course, unless someone
 * saved a newer version since it was opened (returned as a conflict; pass force to overwrite).
 */
export async function saveCourse(course: Course, ref: CloudRef | null, opts: { force?: boolean } = {}): Promise<SaveResult> {
  const client = sb();
  const cols = "id, version, owner_id, group_id";
  if (!ref) {
    const id = crypto.randomUUID();
    const { data, upload } = await courseData(course, id);
    const { data: row, error } = await client.from("courses").insert({ id, name: course.name, data }).select(cols).single();
    if (error || !row) throw new CloudError(friendly(error, "Couldn't save the course."));
    await uploadIfNeeded(upload);
    return { ok: true, ref: { id: row.id, version: row.version, ownerId: row.owner_id, groupId: row.group_id } };
  }
  const { data, upload } = await courseData(course, ref.id);
  if (upload) await uploadIfNeeded(upload); // before the save, so the saved course never points at a missing file
  let q = client.from("courses").update({ name: course.name, data }).eq("id", ref.id);
  if (!opts.force) q = q.eq("version", ref.version);
  const { data: row, error } = await q.select(cols).maybeSingle();
  if (error) throw new CloudError(friendly(error, "Couldn't save the course."));
  if (row) return { ok: true, ref: { id: row.id, version: row.version, ownerId: row.owner_id, groupId: row.group_id } };
  // Nothing updated: deleted, no permission, or someone saved first.
  const { data: cur } = await client.from("courses").select("version, updated_at, editor:profiles!courses_updated_by_fkey(display_name, email)").eq("id", ref.id).maybeSingle();
  if (!cur) throw new CloudError("This course is no longer in your account (it was deleted or unshared). Save it as a new course instead.", "gone");
  if (cur.version === ref.version || opts.force) throw new CloudError("You can view this course but not change it. Save a copy to keep your changes.", "readonly");
  const ed = (Array.isArray(cur.editor) ? cur.editor[0] : cur.editor) as { display_name?: string; email?: string } | null;
  return { ok: false, conflict: { version: cur.version, updatedAt: cur.updated_at, updatedBy: ed?.display_name || ed?.email || "someone" } };
}

export async function openCloudCourse(id: string): Promise<{ course: Course; ref: CloudRef }> {
  const client = sb();
  const { data: row, error } = await client.from("courses").select("id, name, data, version, owner_id, group_id").eq("id", id).single();
  if (error || !row) throw new CloudError(friendly(error, "Couldn't open that course."));
  const data = { ...(row.data as Record<string, unknown>), name: row.name } as Record<string, unknown> & { image?: { file?: string; dataUrl?: string } | null };
  if (data.image?.file) {
    const { data: blob, error: e2 } = await client.storage.from(BUCKET).download(data.image.file);
    if (e2 || !blob) data.image = null; // course still opens, without its background image
    else { data.image = { ...data.image, dataUrl: await blobToDataUrl(blob) }; delete data.image.file; }
  }
  return { course: deserialize(JSON.stringify(data)), ref: { id: row.id, version: row.version, ownerId: row.owner_id, groupId: row.group_id } };
}

export async function deleteCloudCourse(id: string): Promise<void> {
  const client = sb();
  const { data: files } = await client.storage.from(BUCKET).list(id);
  if (files?.length) await client.storage.from(BUCKET).remove(files.map((f) => `${id}/${f.name}`));
  const { error } = await client.from("courses").delete().eq("id", id);
  if (error) throw new CloudError(friendly(error, "Couldn't delete the course."));
}
