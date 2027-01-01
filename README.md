# For the Record

Our album club. Every week the club listens to one album, front to back. During the week everyone scores it
(0.0 to 10.0), picks a favorite track and writes a review. Reviews stay off the record until Sunday night, or
until everyone's in, and then they're revealed together.

Outside the weekly album, members log whatever else they listen to in **Records**, the club's shared listening
diary. Everyone can read those reviews; the scores show once you've logged the album yourself. A strip at the top of
Records opens each member's **stats**: albums and hours, favorites, variety, taste matches and the club's best picks.

The app lives at `https://<github-username>.github.io/for-the-record/` once it's set up ([SETUP.md](SETUP.md)).
It installs to the home screen on iPhone and Android.

## How a week works

- **Sunday, 11 PM New York time:** last week's reviews are revealed, and the new album is drawn.
- **The draw:** if someone locked an album in for that week, it's that one. Otherwise it's a random album from the
  pool, preferring one from a different suggester and a different genre than last week's.
- **Locks:** everyone can lock one album in for one future week at a time. Others see that the week is taken,
  but not which album or who locked it.
- **Early reveal:** once every member has put a review on the record, the reviews are revealed straight away.
- **Late reviews:** after a reveal, anyone who hadn't submitted can still add a review. It's marked late.
- **Secrets:** nobody sees who suggested an album until its reveal.

## What's in this folder

| Path | What it is |
|---|---|
| `app/` | The app itself: plain HTML, CSS and JavaScript, with no build step. This folder is what gets published. |
| `app/js/config.js` | The Supabase address and publishable key. Empty means the local demo. |
| `supabase/schema.sql` | The database: tables, who may see what, and the weekly draw and reveal. Paste into Supabase's SQL Editor. |
| `supabase/functions/notify/` | The notification sender, which runs on Supabase. It encrypts each notification for its phone and sends it. |
| `.secrets/` | The sender's private key, on this computer only. Git ignores this folder. |
| `tools/` | Things for this computer only: the local test server, the database tests, and the icon drawer. |
| `.github/workflows/pages.yml` | Publishes `app/` to GitHub Pages on every push to `main`. |
| `.github/workflows/check-in.yml` | Checks in with Supabase every 4 hours, so a quiet week never gets the project paused. |
| `SETUP.md` | Step-by-step setup for Supabase, GitHub Pages and the phones. |

## How it fits together

The app never reads the database tables directly. It calls a handful of database functions (`get_state`,
`save_review`, `suggest_album` and so on), and each one checks who is asking and hides what isn't theirs to see
yet: other people's reviews before the reveal, who suggested what, and whose lock is whose. Every function returns
the whole state of the club, which the app then shows.

If the club's Spotify app keys are saved in Supabase Vault, `spotify_albums` searches Spotify from inside
the database (with the `http` extension), so the app can fill in each album's Spotify link without the keys ever
reaching a phone. See "Automatic Spotify links" in [SETUP.md](SETUP.md).

Notifications work the same way: the database decides. At the changeover, at an early reveal, and for last calls,
it queues a notification (`push_outbox`) for each member who has turned them on, holding any that would land
between midnight and 8 AM in that member's time zone. Then it wakes the sender (`supabase/functions/notify`)
through `pg_net`. The sender encrypts each notification for its phone and hands it to the phone's push service
(Apple's or Google's), following the Web Push standards (RFC 8291 and RFC 8292). See "Phone notifications" in
[SETUP.md](SETUP.md).

A timer in the database (`pg_cron`) runs `tick()` every 5 minutes to reveal and draw on time, queue last calls,
wake the sender, and clear listens deleted more than 30 days ago. The app also runs `tick()`
whenever someone opens it, so weeks still change if the timer is ever off.

Stats come from `get_stats`, which follows the same rule as Records: your own scores always count, and someone
else's only once you've scored that album yourself (and never while it's sealed in the pool or this week). Records
sends each album's visible scores too, so the strip at its top adds up whatever list is showing.

When someone picks an album to suggest or log, the phone looks it up on MusicBrainz (the free, user-written music
database) for the artist's country, the album's language and up to three finer genres (`styles`). Anything typed
wins, and `fill_album_facts` only fills blanks; the admin can fill in older albums from Settings.

Deleting a listen moves it, with its replies and reactions, to `deleted_listens` for 30 days (Recently deleted, in
Settings), so `restore_listen` can bring it back exactly as it was.

Supabase pauses a free project after a week with too little database activity. So a GitHub workflow
(`.github/workflows/check-in.yml`) calls `check_in()` every 4 hours with the publishable key; all it does is count.
Each run also switches the workflow on again, because GitHub turns off a public repository's schedules after 60
days without activity. If it ever stops anyway, Supabase emails a warning a week before pausing, and a paused project
can be restored from the dashboard with its data.

## Trying it on this computer

```powershell
cd tools
npm install
npm run serve
```

Then open http://localhost:5180/app/. While `app/js/config.js` is empty, the app runs as a demo: the real database
rules run inside the browser with five made-up members, and the **Demo** button lets you switch members, move the
clock forward, and have the others submit reviews. (Notifications only pretend in the demo.) `npm test`, in the
`tools` folder, runs the database, stats, Spotify and MusicBrainz matching, and notification tests. Once `config.js` is filled in, add `?demo` to the address
(http://localhost:5180/app/?demo) to get the demo back on this computer.

Tests: `npm test` (in `tools`) checks the database rules and how albums are matched to Spotify.
