# Putting For the Record online

Two free accounts, about 30 minutes. You do the sign-ups; I do the rest.

| What | Service | Cost |
|---|---|---|
| Shared database, sign-in, and the Sunday timer | Supabase | Free plan |
| Hosting (the link everyone opens on their phones) | GitHub Pages | Free (public repository) |

Sign up for both with a personal email, not a school or work one.

---

## Part 1: Supabase (the shared database)

1. Go to **supabase.com** and sign up.
2. Click **New project**.
   - Name: `for-the-record`
   - Database password: let it generate one and save it in your password manager. The app never needs it.
   - Region: **East US** (good for members on the US East Coast and in Europe).
   - Wait a minute or two while it sets up.
3. Set up the database: open **SQL Editor** (left sidebar), then **New query**. Paste in the whole file
   `for-the-record/supabase/schema.sql`, then click **Run**. You should see "Success. No rows returned."
   It's safe to run again later: when I change the rules, you'll paste in the new version the same way.
4. Check the Sunday timer: open **Integrations**, then **Cron** (on some projects it's **Database**, then **Cron Jobs**).
   You should see a job called `for-the-record-tick` that runs every 5 minutes. It reveals reviews and draws the
   new album on time. If it isn't there, tell me. The app still changes weeks whenever someone opens it.
5. Turn off email confirmation, so new accounts work straight away:
   **Authentication**, then **Sign In / Providers**, then **Email**. Switch **Confirm email** off and save.
   Leave **Allow new users to sign up** on for now.
6. Get the two connection values: **Project Settings**, then **API Keys**. Copy:
   - the **Project URL** (looks like `https://abcdefgh.supabase.co`; if it isn't on that page, it's under **Data API** or the **Connect** button at the top)
   - the **publishable** key (starts `sb_publishable_`; older projects call it the **anon / public** key)

   Never share the **secret** or **service_role** key. The app doesn't use it, and it gets around every rule.
7. Send me those two values, and I'll put them in `app/js/config.js`. They're safe to be public: the database rules
   decide who can see what.

---

## Part 2: GitHub Pages (the hosting)

1. If you don't have a personal GitHub account yet, sign up at **github.com**. If your browser is signed in to a
   school or work GitHub account, use a private or incognito window so the two stay separate.
2. Sign in to the GitHub tool on this computer. It isn't signed in to any account yet. Run:

   ```powershell
   gh auth login
   ```

   - Choose **GitHub.com**, then **HTTPS**, then **Login with a web browser**.
   - It shows an 8-character code. Open **github.com/login/device**, sign in with your **personal** account
     (in a private window if your browser knows a school or work account), and enter the code.
3. Tell me it's done and your GitHub username. I'll then:
   - check that the tool is using your personal account,
   - create a public repository called **for-the-record** under your account,
   - label the changes with your account's private GitHub email address, not your real one,
   - switch on GitHub Pages and publish.

   The repository has to be **public** for free hosting. Anyone could read the *code*, but not the club's data:
   albums, reviews and accounts live in Supabase, behind sign-in.
4. About a minute later the app is live at:
   `https://<your-github-username>.github.io/for-the-record/`
5. Back in Supabase, open **Authentication**, then **URL Configuration**, and set **Site URL** to that address.
   Password-reset emails link back to it.

After that, every change I push goes live in about a minute.

---

## Part 3: On your phones

**You go first.** The first person to join becomes the club admin.

1. Open the link above on your phone.
   - **iPhone:** in Safari, tap **Share**, then **Add to Home Screen**. The name under the icon is **The Record**,
     because the full name gets cut off; you can change it in that box.
   - **Android:** in Chrome, tap the **⋮** menu, then **Install app** (or **Add to Home screen**).
2. Open the app from the home screen, tap **New here? Create an account**, then pick the name the club will see.
3. Send the link to everyone else. They do the same two steps.
4. **Once everyone is in:** in Supabase, go to **Authentication**, then **Sign In / Providers**, and switch
   **Allow new users to sign up** off. That way nobody else can make an account.
5. **Before Sunday, January 3 at 11 PM New York time:** everyone adds a few albums in **Up next**, so the first draw
   has plenty to choose from.

## Automatic Spotify links (optional)

With this on, the app finds each album's Spotify link by itself. It needs a free Spotify developer app,
which Spotify only lets people with Spotify Premium create. Nobody else has to sign in to Spotify.

1. Go to **developer.spotify.com/dashboard** and log in with your Spotify account. Accept the developer terms if asked.
2. Click **Create app** and fill in:
   - **App name:** `For the Record`
   - **App description:** `Looks up album links for our album club.`
   - **Redirect URI:** the app's address, `https://<your-github-username>.github.io/for-the-record/`, then click **Add**.
     The app doesn't use it, but the form requires one.
   - Under the APIs, tick **Web API**. Tick the terms box, then **Save**.
3. Open the new app's **Settings**. Copy the **Client ID**, then click **View client secret** and copy the **Client secret**.
4. In Supabase, open **SQL Editor**, then **New query**. Paste the two lines below, replace the two placeholders
   with your values (keep the quote marks), and click **Run**:

   ```sql
   select vault.create_secret('PASTE THE CLIENT ID HERE', 'spotify_client_id');
   select vault.create_secret('PASTE THE CLIENT SECRET HERE', 'spotify_client_secret');
   ```

   The keys go into Supabase's encrypted Vault. Phones never see them. To change one later, use
   **Integrations**, then **Vault**, in Supabase.
5. In the app, tap your initial, then under **Admin**, **Spotify links** should say **Connected**.
   Tap **Find the missing links** to fill in the albums already in the pool.

## Phone notifications

The club's notifications (a new album, an early reveal, and a last call on deadline day) are sent by a small
sender that runs on Supabase: `supabase/functions/notify`. Setting it up takes Supabase's command-line tool,
which `npm install` in the `tools` folder already includes. Run these in PowerShell, from the `tools` folder.

1. Make the club's notification keys, once:

   ```powershell
   node make-vapid-keys.mjs https://<your-github-username>.github.io/for-the-record/
   ```

   The public key goes into `app/js/config.js`. The private key goes into `.secrets/vapid.env`, which git ignores.
   Keep a copy of that file somewhere safe. If it's ever lost, make new keys with `--force` and save them in
   Supabase again (step 3); phones pick up the new key the next time the app opens, or with a tap on
   **Turn on notifications**.
2. Sign the tool in to your Supabase account (it opens your browser):

   ```powershell
   npx supabase login
   ```

3. Save the keys in Supabase and put the sender online. `<project-ref>` is the part of your Project URL before
   `.supabase.co`:

   ```powershell
   npx supabase secrets set --env-file ../.secrets/vapid.env --remote=<project-ref>
   npx supabase functions deploy notify --workdir .. --remote=<project-ref> --no-verify-jwt --use-api
   ```

   `--workdir ..` points the tool at the project folder, where the sender's code is. `--no-verify-jwt` lets
   the database call the sender without signing in. That's safe: the sender only ever sends what the
   database has queued.
4. Run `supabase/schema.sql` in the SQL Editor again (it keeps the club's data), then publish the app.
5. As the admin, open **Settings** on your phone and tap **Turn on notifications**. That also tells the club
   where its sender is. Then tap **Send a test**.

Everyone else turns them on in **Settings** too, or from the card on **This week**. On iPhone, notifications
need iOS 16.4 or later, and the app has to be opened from the home screen.

## Your admin tools

Tap your initial in the top corner, then scroll to **Admin**:

- **Redraw this week:** swaps this week's album for another random one. It only works until someone puts a
  review on the record.
- **Weeks off:** takes a future week off (no album that week). Any lock on that week is cancelled.
- **Remove from the pool:** open any album in **Up next**.
- **Spotify links:** once Spotify is connected (above), fills in links for albums that don't have one.
