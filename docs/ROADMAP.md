# Roadmap

Track Builder runs in two places from the same code: the website at
**track.apexsites.club** and the desktop app (Windows, Mac, Linux).
Accounts, clubs, saved courses and sharing live in Track Builder's own
**Supabase** project (separate from Apex). The database setup is in
`supabase/migrations/` and deploys to Supabase when it is merged to `main`.
Apex stays an optional connection for linking courses to events and
publishing community track maps.

## Done

- [x] Website at track.apexsites.club (AWS Amplify, `amplify.yml`)
- [x] Sign in with an ApexSites.club club account (for Apex features)

## Now: free accounts and cloud save

Turned on by `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` at
build time; without them the app works as before, with no sign-in.

- [x] Database: profiles, groups, members, invites, courses, versions,
      shares, background-image storage, all behind row-level security
- [x] Sign-in screen: email a sign-in code (or click the link); the same
      code creates the free account. Works in the browser and desktop app.
- [x] "Try it without an account": everything works, but Save and Export
      ask you to sign in. The course stays open when you do.
- [x] Save to your account, Open from it on any computer; every save is
      kept as a version (latest 50)
- [x] Warning before overwriting someone else's newer save (replace it,
      or keep both)
- [x] Supabase set-up: Site URL and redirect URLs, sign-in email with
      the code (`{{ .Token }}`), own email sender (Resend)
- [x] Build settings in Amplify and in GitHub repository variables

## Now: clubs and invites

- [x] After the first sign-in, pick your club: find it and ask to join (an
      admin lets you in), accept an invite, or add a new club (you become
      its admin). Asking to join is enough to start using the app.
- [x] Invite by email (admins): makes a 14-day link to email or copy; the
      invited person also sees it when they sign in with that email.
- [x] Roles: Admin (owner), Member (editor), Viewer. Admins approve join
      requests, change roles, remove members; a club keeps one admin.
- [x] New courses are shared with your club; Open shows club courses and
      lets the owner switch a course to "Only me" or another club.
- [ ] Invite emails sent by Track Builder itself (now: the admin's own
      email app via the "Email the invite" button)
- [ ] Link a club to its ApexSites.club organization (optional).

## Then: sharing

- Share a course with a registered user by email (viewer or editor).
- Read-only link that opens without an account (map, cones, line, 3D),
  for a Safety Steward or a host club.
- Version history: see earlier saves and restore one.
- Copy a course into another club.

## Later

- Live co-editing: see who else has the course open (Supabase Realtime).
- Thumbnails in the Open list.

## Ideas

- Install the website as an app that works offline at the site.
