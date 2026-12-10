# Roadmap

Track Builder runs in two places from the same code: the website at
**track.apexsites.club** and the desktop app (Windows, Mac, Linux).
Accounts, clubs and storage live in **Apex** (studio.apexsites.club),
not in this repo. This repo only calls Apex's API.

## Now: the website

- [x] Website build and hosting config (`amplify.yml`, AWS Amplify)
- [x] Sign in with an existing ApexSites.club club account from the website
- [ ] Hosting live at track.apexsites.club

Anyone can design, check, run the 3D view and export without an account.
Signing in is needed only to link a course to an event or to publish a
community track map.

## Next: free accounts and clubs (Apex work)

Today an Apex account always comes with a paid club website (after a
14-day trial). Track Builder needs a free account that isn't tied to a
website.

- **Create a free account** from Track Builder: name, email, password.
- **Set up a club, or join one.** The person who sets up a club is its
  admin and invites others; members join by invite. A club without a
  website is a "Track Builder" club on a free plan, with no trial clock.
  This follows the existing free **Sponsor** club type.
- **Sign-in approval works for free accounts.** Apex's approval page is
  currently inside the paid dashboard.
- **Track Builder sees free clubs.** The app API currently lists only
  clubs with Apex, so a free club couldn't publish track maps.
- **Upgrade path:** "Get a website" turns the same club into an Apex
  trial and creates its site, keeping its courses and track maps.

Build this in Apex's standalone sign-up (the separation plan), not in
Launchpad: Apex is moving off Launchpad.

## Then: saved courses your club can see

- **Cloud save** of courses to the club, alongside Save to file.
- **Club course library:** everyone in the club can open the club's
  courses; editors and admins can change them, viewers can only look.
- **Versions:** keep earlier versions when a course is saved again, so
  nobody loses work to someone else's change.
- **Open from anywhere:** start on the website, finish in the desktop
  app, and the other way round.

## Then: sharing

- **Share link:** a read-only link to a course (map, cones, line, 3D
  run-through) for people without an account, such as a Safety Steward
  or a host club.
- **Share with another club:** copy a course into another club's library.
- Linking courses to events and community track maps already exist for
  clubs with an ApexSites.club website.

## Later: desktop apps require a free account

Once free sign-up is live in production, the desktop apps ask people to
sign in on first launch, to grow the club community.

- Sign in once; the app stays signed in.
- Never lock anyone out offline (no signal at the site): if Apex can't
  be reached, the app keeps working.
- Don't turn this on before free sign-up is live, or new users can't get
  in at all.

## Ideas

- Install the website as an app that works offline at the site.
