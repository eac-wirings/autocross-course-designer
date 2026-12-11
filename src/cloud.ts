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

/** Emails a sign-in code (and a sign-in link). New emails get an account automatically. */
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
 * A new course is shared with opts.groupId (a club) when given.
 */
export async function saveCourse(course: Course, ref: CloudRef | null, opts: { force?: boolean; groupId?: string | null } = {}): Promise<SaveResult> {
  const client = sb();
  const cols = "id, version, owner_id, group_id";
  if (!ref) {
    const id = crypto.randomUUID();
    const { data, upload } = await courseData(course, id);
    const { data: row, error } = await client.from("courses").insert({ id, name: course.name, data, group_id: opts.groupId ?? null }).select(cols).single();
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

export async function setCourseClub(courseId: string, groupId: string | null): Promise<void> {
  const { data, error } = await sb().from("courses").update({ group_id: groupId }).eq("id", courseId).select("id").maybeSingle();
  if (error) throw new CloudError(friendly(error, "Couldn't change who sees this course."));
  if (!data) throw new CloudError("Only the person who saved this course can change who sees it.");
}

// ---------------------------------------------------------------- clubs
// In the database: owner = Admin, editor = Member, viewer = Viewer (can open club courses, can't change them).

export type ClubRole = "owner" | "editor" | "viewer";
export const ROLE_LABEL: Record<ClubRole, string> = { owner: "Admin", editor: "Member", viewer: "Viewer" };

export interface Club { id: string; name: string; location: string | null; role: ClubRole }
export interface JoinRequest { groupId: string; name: string; location: string | null; createdAt: string }
export interface ClubInvite { token: string; groupId: string; name: string; location: string | null; role: ClubRole; invitedBy: string; expiresAt: string }
export interface ClubStatus { clubs: Club[]; requests: JoinRequest[]; invites: ClubInvite[] }

/** The site that invite links open. The desktop app has no web address of its own. */
export const WEB_URL = typeof window !== "undefined" && /^https?:$/.test(location.protocol) && !("__TAURI_INTERNALS__" in window)
  ? location.origin : "https://track.apexsites.club";

export async function loadClubStatus(userId: string): Promise<ClubStatus> {
  const client = sb();
  const [m, r, i] = await Promise.all([
    client.from("group_members").select("role, group:groups(id, name, location)").eq("user_id", userId),
    client.rpc("my_join_requests"),
    client.rpc("my_club_invites"),
  ]);
  const err = m.error ?? r.error ?? i.error;
  if (err) throw new CloudError(friendly(err, "Couldn't load your club."));
  const clubs = (m.data ?? []).flatMap((row) => {
    const g = (Array.isArray(row.group) ? row.group[0] : row.group) as { id: string; name: string; location: string | null } | null;
    return g ? [{ id: g.id, name: g.name, location: g.location, role: row.role as ClubRole }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name));
  const requests = ((r.data ?? []) as { group_id: string; group_name: string; location: string | null; created_at: string }[])
    .map((x) => ({ groupId: x.group_id, name: x.group_name, location: x.location, createdAt: x.created_at }));
  const invites = ((i.data ?? []) as { token: string; group_id: string; group_name: string; location: string | null; role: ClubRole; invited_by: string | null; expires_at: string }[])
    .map((x) => ({ token: x.token, groupId: x.group_id, name: x.group_name, location: x.location, role: x.role, invitedBy: x.invited_by ?? "", expiresAt: x.expires_at }));
  return { clubs, requests, invites };
}

export interface ClubSearchHit { id: string; name: string; location: string | null; members: number; isMember: boolean; requested: boolean }

export async function searchClubs(q: string): Promise<ClubSearchHit[]> {
  if (q.trim().length < 2) return [];
  const { data, error } = await sb().rpc("search_clubs", { q: q.trim() });
  if (error) throw new CloudError(friendly(error, "Couldn't search clubs."));
  return ((data ?? []) as { id: string; name: string; location: string | null; members: number; is_member: boolean; requested: boolean }[])
    .map((x) => ({ id: x.id, name: x.name, location: x.location, members: x.members, isMember: x.is_member, requested: x.requested }));
}

/** "joined" when an open invite for this email let them straight in, otherwise "requested" (an admin approves). */
export async function requestToJoin(groupId: string, note?: string): Promise<"joined" | "requested" | "member"> {
  const { data, error } = await sb().rpc("request_to_join", { club: groupId, note: note ?? null });
  if (error) throw new CloudError(friendly(error, "Couldn't send the request."));
  return data as "joined" | "requested" | "member";
}

export async function withdrawRequest(groupId: string, userId: string): Promise<void> {
  const { error } = await sb().from("group_join_requests").delete().eq("group_id", groupId).eq("user_id", userId);
  if (error) throw new CloudError(friendly(error, "Couldn't withdraw the request."));
}

export async function createClub(name: string, location: string): Promise<string> {
  const id = crypto.randomUUID();
  const { error } = await sb().from("groups").insert({ id, name: name.trim(), location: location.trim() || null });
  if (error) throw new CloudError(friendly(error, "Couldn't create the club."));
  return id;
}

export async function updateClub(groupId: string, name: string, location: string): Promise<void> {
  const { error } = await sb().from("groups").update({ name: name.trim(), location: location.trim() || null }).eq("id", groupId);
  if (error) throw new CloudError(friendly(error, "Couldn't rename the club."));
}

export async function inviteInfo(token: string): Promise<{ groupName: string; email: string; expired: boolean; accepted: boolean } | null> {
  if (!supabase) return null;
  const { data } = await supabase.rpc("invite_info", { invite_token: token });
  const row = ((data ?? []) as { group_name: string; email: string; expired: boolean; accepted: boolean }[])[0];
  return row ? { groupName: row.group_name, email: row.email, expired: row.expired, accepted: row.accepted } : null;
}

export async function acceptInvite(token: string): Promise<string> {
  const { data, error } = await sb().rpc("accept_invite", { invite_token: token });
  if (error) throw new CloudError(friendly(error, "Couldn't accept the invite."));
  return data as string;
}

export interface ClubMember { userId: string; name: string; email: string; role: ClubRole }

export async function listMembers(groupId: string): Promise<ClubMember[]> {
  const { data, error } = await sb().from("group_members").select("user_id, role, profile:profiles(display_name, email)").eq("group_id", groupId);
  if (error) throw new CloudError(friendly(error, "Couldn't load the members."));
  return (data ?? []).map((r) => {
    const p = (Array.isArray(r.profile) ? r.profile[0] : r.profile) as { display_name?: string; email?: string } | null;
    return { userId: r.user_id, name: p?.display_name || p?.email || "", email: p?.email ?? "", role: r.role as ClubRole };
  }).sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === "owner" ? -1 : b.role === "owner" ? 1 : 0));
}

export async function setMemberRole(groupId: string, userId: string, role: ClubRole): Promise<void> {
  const { error } = await sb().from("group_members").update({ role }).eq("group_id", groupId).eq("user_id", userId);
  if (error) throw new CloudError(friendly(error, "Couldn't change the role."));
}

/** Remove a member (admins), or leave the club (yourself). */
export async function removeMember(groupId: string, userId: string): Promise<void> {
  const { error } = await sb().from("group_members").delete().eq("group_id", groupId).eq("user_id", userId);
  if (error) throw new CloudError(friendly(error, "Couldn't remove them from the club."));
}

export interface PendingInvite { id: string; email: string; role: ClubRole; token: string; expiresAt: string }

export async function listInvites(groupId: string): Promise<PendingInvite[]> {
  const { data, error } = await sb().from("group_invites").select("id, email, role, token, expires_at")
    .eq("group_id", groupId).is("accepted_at", null).gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false });
  if (error) throw new CloudError(friendly(error, "Couldn't load the invites."));
  return (data ?? []).map((r) => ({ id: r.id, email: r.email, role: r.role as ClubRole, token: r.token, expiresAt: r.expires_at }));
}

export async function createInvite(groupId: string, email: string, role: ClubRole): Promise<PendingInvite> {
  const { data, error } = await sb().from("group_invites").insert({ group_id: groupId, email: email.trim().toLowerCase(), role })
    .select("id, email, role, token, expires_at").single();
  if (error || !data) throw new CloudError(friendly(error, "Couldn't create the invite."));
  return { id: data.id, email: data.email, role: data.role as ClubRole, token: data.token, expiresAt: data.expires_at };
}

export async function revokeInvite(id: string): Promise<void> {
  const { error } = await sb().from("group_invites").delete().eq("id", id);
  if (error) throw new CloudError(friendly(error, "Couldn't cancel the invite."));
}

export const inviteLink = (token: string) => `${WEB_URL}/?invite=${token}`;

export interface JoinRequestIn { userId: string; name: string; email: string; note: string | null; createdAt: string }

export async function clubJoinRequests(groupId: string): Promise<JoinRequestIn[]> {
  const { data, error } = await sb().rpc("club_join_requests", { club: groupId });
  if (error) throw new CloudError(friendly(error, "Couldn't load join requests."));
  return ((data ?? []) as { user_id: string; email: string; display_name: string | null; note: string | null; created_at: string }[])
    .map((x) => ({ userId: x.user_id, name: x.display_name || x.email, email: x.email, note: x.note, createdAt: x.created_at }));
}

export async function answerJoinRequest(groupId: string, userId: string, approve: boolean, role: ClubRole = "editor"): Promise<void> {
  const { error } = await sb().rpc("answer_join_request", { club: groupId, requester: userId, approve, new_role: role });
  if (error) throw new CloudError(friendly(error, "Couldn't answer the request."));
}
