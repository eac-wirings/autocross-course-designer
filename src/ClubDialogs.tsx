// Clubs: pick or add your club after signing in, accept invites, and manage members.
import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  CloudError, ROLE_LABEL, acceptInvite, answerJoinRequest, clubJoinRequests, createClub, createInvite, displayName, inviteInfo,
  inviteLink, listInvites, listMembers, removeMember, requestToJoin, revokeInvite, searchClubs, setMemberRole, signOutCloud,
  updateClub, withdrawRequest,
  type Club, type ClubMember, type ClubRole, type ClubSearchHit, type ClubStatus, type JoinRequestIn, type PendingInvite,
} from "./cloud";

const errText = (e: unknown) => (e instanceof CloudError || e instanceof Error ? e.message : String(e));
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const place = (loc: string | null) => (loc ? ` · ${loc}` : "");

/** Find your club and ask to join, accept an invite, or add a club that isn't listed. */
export function ClubPicker({ session, status, onChanged }: { session: Session; status: ClubStatus; onChanged(): void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<ClubSearchHit[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [loc, setLoc] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    if (q.trim().length < 2) return;
    const t = setTimeout(() => { searchClubs(q).then(setHits).catch((e) => setMsg(errText(e))); }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const shown = q.trim().length < 2 ? null : hits;

  const run = async (f: () => Promise<unknown>) => {
    setBusy(true); setMsg("");
    try { await f(); onChanged(); } catch (e) { setMsg(errText(e)); } finally { setBusy(false); }
  };
  const join = (h: ClubSearchHit) => run(async () => {
    const r = await requestToJoin(h.id);
    setHits((l) => l?.map((x) => (x.id === h.id ? { ...x, requested: r === "requested", isMember: r !== "requested" } : x)) ?? null);
  });
  const create = () => {
    if (!name.trim()) { setMsg("Enter your club's name."); return; }
    void run(() => createClub(name, loc));
  };

  return (
    <div className="club-picker">
      {status.invites.length > 0 && (
        <div className="club-invites">
          {status.invites.map((i) => (
            <div key={i.token} className="club-row invite">
              <span><b>{i.name}</b>{place(i.location)}<br /><span className="small">{i.invitedBy ? `${i.invitedBy} invited you` : "You're invited"} as {ROLE_LABEL[i.role].toLowerCase()}</span></span>
              <button className="primary" disabled={busy} onClick={() => void run(() => acceptInvite(i.token))}>Join</button>
            </div>
          ))}
        </div>
      )}

      {status.requests.length > 0 && (
        <div className="club-requests">
          {status.requests.map((r) => (
            <div key={r.groupId} className="club-row">
              <span><b>{r.name}</b>{place(r.location)}<br /><span className="small">Asked to join {day(r.createdAt)}. An admin of the club lets you in.</span></span>
              <button disabled={busy} onClick={() => void run(() => withdrawRequest(r.groupId, session.user.id))}>Withdraw</button>
            </div>
          ))}
        </div>
      )}

      {!creating ? (
        <>
          <label className="field">Find your club
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Club name or city" />
          </label>
          {shown && (
            <ul className="club-results">
              {shown.map((h) => (
                <li key={h.id} className="club-row">
                  <span><b>{h.name}</b>{place(h.location)}<br /><span className="small">{h.members} {h.members === 1 ? "member" : "members"}</span></span>
                  {h.isMember ? <span className="small">You're in</span>
                    : h.requested ? <span className="small">Asked ✓</span>
                    : <button disabled={busy} onClick={() => void join(h)}>Ask to join</button>}
                </li>
              ))}
              {shown.length === 0 && <li className="small">No club matches "{q.trim()}".</li>}
            </ul>
          )}
          <p className="small">
            Not listed? <button className="link" onClick={() => { setCreating(true); setName(q.trim()); setMsg(""); }}>Add your club</button>. You'll be its admin and can invite the others.
          </p>
        </>
      ) : (
        <form className="signin-form" onSubmit={(e) => { e.preventDefault(); create(); }}>
          <label>Club name<input autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="e.g. Cascade Sports Car Club" /></label>
          <label>City or region (optional)<input value={loc} maxLength={120} onChange={(e) => setLoc(e.target.value)} placeholder="e.g. Seattle, WA" /></label>
          <button className="primary" type="submit" disabled={busy}>{busy ? "Adding…" : "Add club"}</button>
          <p className="small"><button type="button" className="link" onClick={() => setCreating(false)}>Back to search</button></p>
        </form>
      )}
      {msg && <p className="err">{msg}</p>}
    </div>
  );
}

/** Full page after the first sign-in, until the person is in (or has asked to join) a club. */
export function ClubGate({ session, status, onChanged, onSignedOut }: { session: Session; status: ClubStatus; onChanged(): void; onSignedOut(): void }) {
  return (
    <div className="gate">
      <div className="gate-card">
        <div className="brand gate-brand"><span className="brand-club">ApexSites.club</span> Track Builder</div>
        <h2 className="gate-h">Pick your club</h2>
        <p className="gate-lead">Courses are shared within your club, so members can open and work on each other's layouts. Find your club, or add it if it isn't here yet.</p>
        <ClubPicker session={session} status={status} onChanged={onChanged} />
        <div className="gate-try small">Signed in as {displayName(session)} · <button className="link" onClick={async () => { await signOutCloud(); onSignedOut(); }}>Sign out</button></div>
      </div>
    </div>
  );
}

/** Opened from an invite link, once signed in. */
export function InviteGate({ token, session, onDone }: { token: string; session: Session; onDone(): void }) {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof inviteInfo>> | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => { inviteInfo(token).then(setInfo).catch(() => setInfo(null)); }, [token]);
  const me = session.user.email ?? "";
  const wrongEmail = !!info && info.email.toLowerCase() !== me.toLowerCase();
  const accept = async () => {
    setBusy(true); setMsg("");
    try { await acceptInvite(token); onDone(); } catch (e) { setMsg(errText(e)); setBusy(false); }
  };
  return (
    <div className="gate">
      <div className="gate-card">
        <div className="brand gate-brand"><span className="brand-club">ApexSites.club</span> Track Builder</div>
        {info === undefined ? <p className="small">Checking the invite…</p>
          : info === null ? <p>This invite link isn't valid. Ask the club admin for a new one.</p>
          : info.accepted ? <p>This invite has already been used.</p>
          : info.expired ? <p>This invite has expired. Ask the club admin for a new one.</p>
          : wrongEmail ? <p>This invite to <b>{info.groupName}</b> was sent to <b>{info.email}</b>, but you're signed in as <b>{me}</b>. Sign out and sign in with {info.email} to accept it, or ask the admin to invite {me}.</p>
          : <><h2 className="gate-h">Join {info.groupName}?</h2><p className="gate-lead">You'll see the club's courses and they'll see the ones you share with the club.</p></>}
        {msg && <p className="err">{msg}</p>}
        <div className="actions gate-actions">
          {wrongEmail && <button onClick={async () => { await signOutCloud(); onDone(); }}>Sign out</button>}
          <button onClick={onDone}>{info && !info.accepted && !info.expired && !wrongEmail ? "Not now" : "Continue"}</button>
          {info && !info.accepted && !info.expired && !wrongEmail && <button className="primary" disabled={busy} onClick={() => void accept()}>{busy ? "Joining…" : `Join ${info.groupName}`}</button>}
        </div>
      </div>
    </div>
  );
}

/** Account and club: members, join requests, invites. */
export function ClubDialog({ session, status, onChanged, onSignedOut, onClose }: {
  session: Session; status: ClubStatus; onChanged(): void; onSignedOut(): void; onClose(): void;
}) {
  const [sel, setSel] = useState(status.clubs[0]?.id ?? "");
  const [picking, setPicking] = useState(status.clubs.length === 0);
  const club = status.clubs.find((c) => c.id === sel) ?? status.clubs[0];
  const [busy, setBusy] = useState(false);
  return (
    <div className="modal-bg">
      <div className="modal wide">
        <h2>Your account and club</h2>
        <p className="small">Signed in as <b>{displayName(session)}</b>{session.user.email && displayName(session) !== session.user.email ? ` (${session.user.email})` : ""}.</p>
        {status.clubs.length > 1 && !picking && (
          <div className="club-tabs">
            {status.clubs.map((c) => <button key={c.id} className={c.id === club?.id ? "active" : ""} onClick={() => setSel(c.id)}>{c.name}</button>)}
          </div>
        )}
        <div className="course-lists">
          {picking || !club
            ? <ClubPicker session={session} status={status} onChanged={() => { onChanged(); setPicking(false); }} />
            : <ClubPanel key={club.id} club={club} me={session} onChanged={onChanged} />}
        </div>
        <div className="actions">
          <button disabled={busy} onClick={async () => { setBusy(true); await signOutCloud(); onSignedOut(); }}>Sign out</button>
          <span style={{ flex: 1 }} />
          {status.clubs.length > 0 && <button onClick={() => setPicking(!picking)}>{picking ? "Back to my club" : "Join or add another club"}</button>}
          <button className="primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

function ClubPanel({ club, me, onChanged }: { club: Club; me: Session; onChanged(): void }) {
  const admin = club.role === "owner";
  const [members, setMembers] = useState<ClubMember[] | null>(null);
  const [reqs, setReqs] = useState<JoinRequestIn[]>([]);
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<ClubRole>("editor");
  const [made, setMade] = useState<PendingInvite | null>(null);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(club.name);
  const [loc, setLoc] = useState(club.location ?? "");
  const [msg, setMsg] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () => Promise.all([
    listMembers(club.id).then(setMembers),
    admin ? clubJoinRequests(club.id).then(setReqs) : null,
    admin ? listInvites(club.id).then(setInvites) : null,
  ]).catch((e) => setMsg(errText(e)));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (f: () => Promise<unknown>, after?: () => void) => {
    setBusy(true); setMsg("");
    try { await f(); after?.(); await load(); } catch (e) { setMsg(errText(e)); } finally { setBusy(false); }
  };
  const invite = () => {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) { setMsg("Enter the email address to invite."); return; }
    if (members?.some((m) => m.email.toLowerCase() === email.trim().toLowerCase())) { setMsg(`${email.trim()} is already in the club.`); return; }
    void run(async () => { setMade(await createInvite(club.id, email, role)); setEmail(""); });
  };
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setNote("Invite link copied. Paste it into an email or message."); }
    catch { prompt("Copy this invite link:", text); }
  };
  const mailto = (inv: PendingInvite) => {
    const link = inviteLink(inv.token);
    const body = `${displayName(me)} invited you to join ${club.name} on Track Builder, a free autocross course designer, so we can share course layouts.\n\nAccept the invite here (sign in with ${inv.email}):\n${link}\n\nThe link works until ${day(inv.expiresAt)}.`;
    return `mailto:${encodeURIComponent(inv.email)}?subject=${encodeURIComponent(`Join ${club.name} on Track Builder`)}&body=${encodeURIComponent(body)}`;
  };
  const leave = () => {
    const last = (members?.length ?? 0) <= 1;
    if (!confirm(last
      ? `Leave ${club.name}? You're its only member, so the club is removed. Your courses stay in your account.`
      : `Leave ${club.name}? You won't see the club's courses any more. Courses you shared with the club stay shared.`)) return;
    void run(() => removeMember(club.id, me.user.id), onChanged);
  };

  return (
    <div className="club-panel">
      {!editing ? (
        <h3 className="club-title">{club.name}<span className="small">{place(club.location)} · you're {admin ? "an admin" : `a ${ROLE_LABEL[club.role].toLowerCase()}`}</span>
          {admin && <button className="link" onClick={() => setEditing(true)}>Rename</button>}</h3>
      ) : (
        <form className="club-edit" onSubmit={(e) => { e.preventDefault(); void run(() => updateClub(club.id, name, loc), () => { setEditing(false); onChanged(); }); }}>
          <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="Club name" />
          <input value={loc} maxLength={120} onChange={(e) => setLoc(e.target.value)} placeholder="City or region" />
          <button className="primary" disabled={busy || !name.trim()}>Save</button>
          <button type="button" onClick={() => setEditing(false)}>Cancel</button>
        </form>
      )}

      {admin && reqs.length > 0 && (
        <>
          <h3>Asking to join</h3>
          <ul className="course-list">
            {reqs.map((r) => (
              <li key={r.userId} className="club-row">
                <span><b>{r.name}</b> <span className="small">{r.email} · {day(r.createdAt)}</span>{r.note && <><br /><span className="small">"{r.note}"</span></>}</span>
                <span className="row-actions">
                  <button disabled={busy} onClick={() => void run(() => answerJoinRequest(club.id, r.userId, false))}>Decline</button>
                  <button className="primary" disabled={busy} onClick={() => void run(() => answerJoinRequest(club.id, r.userId, true, "editor"))}>Let in</button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Members{members ? ` (${members.length})` : ""}</h3>
      {members === null ? <p className="small">Loading…</p> : (
        <ul className="course-list">
          {members.map((m) => (
            <li key={m.userId} className="club-row">
              <span><b>{m.name}</b>{m.userId === me.user.id ? " (you)" : ""} <span className="small">{m.email !== m.name ? m.email : ""}</span></span>
              {admin && m.userId !== me.user.id ? (
                <span className="row-actions">
                  <select value={m.role} disabled={busy} onChange={(e) => void run(() => setMemberRole(club.id, m.userId, e.target.value as ClubRole))}>
                    {(["owner", "editor", "viewer"] as ClubRole[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                  </select>
                  <button className="del" disabled={busy} onClick={() => { if (confirm(`Remove ${m.name} from ${club.name}?`)) void run(() => removeMember(club.id, m.userId)); }}>Remove</button>
                </span>
              ) : <span className="small">{ROLE_LABEL[m.role]}</span>}
            </li>
          ))}
        </ul>
      )}
      <p className="small">Admins manage the club. Members open and edit club courses. Viewers can open them but not change them.</p>

      {admin && (
        <>
          <h3>Invite someone</h3>
          <form className="club-invite" onSubmit={(e) => { e.preventDefault(); invite(); }}>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="their@email.com" />
            <select value={role} onChange={(e) => setRole(e.target.value as ClubRole)}>
              <option value="editor">Member</option>
              <option value="viewer">Viewer</option>
              <option value="owner" disabled>Admin (promote after they join)</option>
            </select>
            <button className="primary" disabled={busy}>Create invite</button>
          </form>
          {made && (
            <div className="invite-made">
              <p className="small">Invite for <b>{made.email}</b> is ready. Send them the link; it works for 14 days. They'll also see it when they sign in with that email.</p>
              <div className="row-actions">
                <a className="btn primary" href={mailto(made)}>Email the invite</a>
                <button onClick={() => void copy(inviteLink(made.token))}>Copy link</button>
              </div>
            </div>
          )}
          {invites.length > 0 && (
            <ul className="course-list">
              {invites.map((i) => (
                <li key={i.id} className="club-row">
                  <span>{i.email} <span className="small">{ROLE_LABEL[i.role]} · until {day(i.expiresAt)}</span></span>
                  <span className="row-actions">
                    <button onClick={() => void copy(inviteLink(i.token))}>Copy link</button>
                    <button className="del" disabled={busy} onClick={() => void run(() => revokeInvite(i.id), () => { if (made?.id === i.id) setMade(null); })}>Cancel</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {note && <p className="small ok">{note}</p>}
      {msg && <p className="err">{msg}</p>}
      <p className="small"><button className="link" disabled={busy} onClick={leave}>Leave {club.name}</button></p>
    </div>
  );
}
