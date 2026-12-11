// Track Builder account screens: sign in (full-page gate or dialog), open from the cloud, account.
import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  CloudError, deleteCloudCourse, displayName, listCourses, sendSignInCode, signOutCloud, verifySignInCode,
  type CloudCourseSummary,
} from "./cloud";

const errText = (e: unknown) => (e instanceof CloudError || e instanceof Error ? e.message : String(e));
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

/** Email → code (6–10 digits, set in Supabase) → signed in. */
function SignInForm({ onSignedIn }: { onSignedIn(s: Session): void }) {
  const [email, setEmail] = useState(() => localStorage.getItem("tb.lastEmail") ?? "");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const send = async () => {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) { setMsg("Enter your email address."); return; }
    setBusy(true); setMsg("");
    try { await sendSignInCode(email); localStorage.setItem("tb.lastEmail", email.trim()); setSent(true); setCode(""); }
    catch (e) { setMsg(errText(e)); }
    finally { setBusy(false); }
  };
  const verify = async () => {
    if (code.replace(/\D/g, "").length < 6) { setMsg("Enter the code from the email."); return; }
    setBusy(true); setMsg("");
    try { onSignedIn(await verifySignInCode(email, code)); }
    catch (e) { setMsg(errText(e)); }
    finally { setBusy(false); }
  };

  return (
    <form className="signin-form" onSubmit={(e) => { e.preventDefault(); void (sent ? verify() : send()); }}>
      {!sent ? (
        <>
          <label>Email<input type="email" autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" /></label>
          <button className="primary" type="submit" disabled={busy}>{busy ? "Sending…" : "Email me a sign-in code"}</button>
          <p className="small">New here? The same code creates your free account.</p>
        </>
      ) : (
        <>
          <p className="small">We sent a sign-in code to <b>{email.trim()}</b>. It can take a minute; check spam too. You can also click the link in the email.</p>
          <label>Code<input inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={10} value={code} onChange={(e) => setCode(e.target.value)} placeholder="12345678" className="code" /></label>
          <button className="primary" type="submit" disabled={busy}>{busy ? "Checking…" : "Sign in"}</button>
          <p className="small"><button type="button" className="link" onClick={() => { setSent(false); setMsg(""); }}>Use a different email</button> · <button type="button" className="link" disabled={busy} onClick={() => void send()}>Send a new code</button></p>
        </>
      )}
      {msg && <p className="err">{msg}</p>}
    </form>
  );
}

/** Full-page welcome shown before the app when nobody is signed in. */
export function SignInGate({ onSignedIn, onTry }: { onSignedIn(s: Session): void; onTry(): void }) {
  return (
    <div className="gate">
      <div className="gate-card">
        <div className="brand gate-brand"><span className="brand-club">ApexSites.club</span> Track Builder</div>
        <p className="gate-lead">Design autocross courses on aerial imagery, check them against the safety rules, and drive them in 3D.</p>
        <p className="gate-free"><b>Free to use.</b> Sign in to save your track layouts and share them with your club.</p>
        <SignInForm onSignedIn={onSignedIn} />
        <div className="gate-try">
          <button className="link" onClick={onTry}>Try it without an account</button>
          <span className="small"> Everything works, but you can't save or export until you sign in.</span>
        </div>
      </div>
    </div>
  );
}

/** Sign-in as a dialog, e.g. when someone in try mode clicks Save. */
export function SignInDialog({ reason, onSignedIn, onClose }: { reason?: string; onSignedIn(s: Session): void; onClose(): void }) {
  return (
    <div className="modal-bg">
      <div className="modal">
        <h2>Sign in to Track Builder</h2>
        <p className="small">{reason ?? "Free to use. Sign in to save your track layouts and share them."} Your current course stays open.</p>
        <SignInForm onSignedIn={onSignedIn} />
        <div className="actions"><button onClick={onClose}>Not now</button></div>
      </div>
    </div>
  );
}

export function AccountDialog({ session, onSignedOut, onClose }: { session: Session; onSignedOut(): void; onClose(): void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="modal-bg">
      <div className="modal">
        <h2>Your Track Builder account</h2>
        <p>Signed in as <b>{displayName(session)}</b>{session.user.email && displayName(session) !== session.user.email ? ` (${session.user.email})` : ""}.</p>
        <p className="small">Courses you save are stored in your account and open on any computer. Clubs, invites and sharing are coming next.</p>
        <div className="actions">
          <button disabled={busy} onClick={async () => { setBusy(true); await signOutCloud(); onSignedOut(); }}>Sign out</button>
          <button className="primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

/** Open a course saved in the account, or a file from this computer. */
export function CloudOpenDialog({ session, currentId, onOpen, onOpenFile, onClose }: {
  session: Session; currentId?: string; onOpen(id: string): void; onOpenFile(): void; onClose(): void;
}) {
  const [list, setList] = useState<CloudCourseSummary[] | null>(null);
  const [msg, setMsg] = useState("");
  const [filter, setFilter] = useState("");
  const load = () => listCourses().then((l) => { setList(l); setMsg(""); }).catch((e) => { setList([]); setMsg(errText(e)); });
  useEffect(() => { void load(); }, []);
  const me = session.user.id;
  const match = (c: CloudCourseSummary) => !filter.trim() || c.name.toLowerCase().includes(filter.trim().toLowerCase());
  const mine = (list ?? []).filter((c) => c.ownerId === me && match(c));
  const shared = (list ?? []).filter((c) => c.ownerId !== me && match(c));

  const del = async (c: CloudCourseSummary) => {
    if (!confirm(`Delete "${c.name}" from your account? This removes it and its saved versions for everyone it's shared with. It can't be undone.`)) return;
    try { await deleteCloudCourse(c.id); load(); } catch (e) { setMsg(errText(e)); }
  };
  const row = (c: CloudCourseSummary, own: boolean) => (
    <li key={c.id} className={c.id === currentId ? "current" : ""}>
      <button className="course-open" onClick={() => onOpen(c.id)}>
        <b>{c.name}</b>
        <span className="small">{when(c.updatedAt)} · v{c.version}{!own && c.ownerName ? ` · from ${c.ownerName}` : ""}{c.id === currentId ? " · open now" : ""}</span>
      </button>
      {own && <button className="del" title="Delete from your account" onClick={() => void del(c)}>Delete</button>}
    </li>
  );

  return (
    <div className="modal-bg">
      <div className="modal wide">
        <h2>Open a course</h2>
        <input className="filter" placeholder="Search your courses" value={filter} onChange={(e) => setFilter(e.target.value)} />
        {list === null ? <p className="small">Loading…</p> : (
          <div className="course-lists">
            <h3>My courses</h3>
            {mine.length ? <ul className="course-list">{mine.map((c) => row(c, true))}</ul> : <p className="small">{filter ? "No matches." : "Nothing saved yet. Click Save to keep the course you're working on."}</p>}
            {shared.length > 0 && <><h3>Shared with me</h3><ul className="course-list">{shared.map((c) => row(c, false))}</ul></>}
          </div>
        )}
        {msg && <p className="err">{msg}</p>}
        <div className="actions">
          <button onClick={onOpenFile} title="Open a .axcourse file saved on this computer">Open a file from this computer…</button>
          <button onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
