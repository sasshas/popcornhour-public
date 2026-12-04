# Popcornhour

A small self-hosted tracker for the movies and TV shows you watch. It runs in Docker on your own computer or NAS, keeps its data in a single SQLite file, and fills itself from your [WeTrakr](https://wetrakr.com) or [Trakt](https://trakt.tv) account (or both).

**What it does**

- Imports your watched history, watchlist, ratings, lists and watched episodes from WeTrakr or Trakt
- Sends the changes you make in the app (watched, watchlist, ratings, favourites, lists, Dropped and On hold) to every service you have connected, after you check them in a preview
- Library views for movies and TV (Watching, Watched, Watchlist, Favourites and more), with posters, scores and streaming availability
- Season and episode progress, your own lists, and a calendar of upcoming releases
- Ratings from IMDb, Rotten Tomatoes and Metascore, full plots, and Wikipedia links for people and episodes
- Automatic backups of your library
- Optional extras: a Plex "Now playing" bar, release notifications through Home Assistant, and a small API for other apps on your network
- One shared password to sign in (it is built for one person or one household)

**What it does not do**

- It never sends your whole library anywhere. Only changes you make inside the app are sent, and removals wait for your tick in the preview. Importing never sends anything back.
- It has no HTTPS or user accounts. Keep it on your home network, and do not expose it to the internet as it is.

This is a personal project that someone shared. It comes without support or guarantees, so keep a backup of your data folder.

---

## What you need before you start

1. **A machine that runs Docker.** A Synology NAS with DSM 7.2 or newer (Container Manager) works. So does any computer with Docker Compose.
2. **A free TMDB API key.** Make an account at [themoviedb.org](https://www.themoviedb.org), then go to Settings, then API, and request a key. It supplies titles, posters and details.
3. **A WeTrakr or Trakt account, and your own API app on it.** See [Connect WeTrakr](#connect-wetrakr) and [Connect Trakt](#connect-trakt). You can use either one, or both.
4. **Optional:** an [OMDb](https://www.omdbapi.com) key (IMDb, Rotten Tomatoes and Metascore ratings) and an [MDBList](https://mdblist.com) key (fills in Rotten Tomatoes where OMDb has none). Without them those scores do not show.

---

## Settings (the `.env` file)

Copy `.env.example` to `.env` and fill it in. Never share this file or commit it anywhere. `.env.example` has a comment above every line, so read that for the details.

| Variable | Needed? | What it is |
|---|---|---|
| `APP_PASSWORD` | Yes | The password you type to sign in |
| `SESSION_SECRET` | Yes | A long random string that signs your login cookie |
| `PUBLIC_URL` | Yes | The address you open the app at, with no trailing slash. For the Trakt connection use `http://localhost:8080` (see [Connect Trakt](#connect-trakt)) |
| `TMDB_API_KEY` | Yes | Your TMDB key |
| `WETRAKR_CLIENT_ID`, `WETRAKR_CLIENT_SECRET` | For WeTrakr | From your WeTrakr app. Both are needed |
| `TRAKT_CLIENT_ID` | For Trakt | From your Trakt app |
| `TRAKT_CLIENT_SECRET` | Optional | Only older Trakt apps have one. If yours shows just a Client ID, leave this empty |
| `OMDB_API_KEY` | Optional | IMDb, Rotten Tomatoes and Metascore ratings |
| `MDBLIST_API_KEY` | Optional | Rotten Tomatoes fallback |
| `WATCH_TOGETHER_NAME` | Optional | Replaces the Favourite heart with an "is interested" toggle for someone you watch with |
| `CRON_SECRET` | Optional | Only if you schedule the new-seasons check |
| `HA_WEBHOOK_URL` | Optional | Home Assistant webhook for release notifications |
| `PLEX_URL`, `PLEX_TOKEN`, `PLEX_USERS` | Optional | Plex "Now playing" and marking watched |
| `HA_NOW_PLAYING_WEBHOOK_URL` | Optional | A pinned "Now playing" notification on an Android phone, through Home Assistant |
| `LIST_API_TOKEN` | Optional | Lets other apps add titles to a list or mark a movie watched |

Make a `SESSION_SECRET` with any of these:

```
openssl rand -hex 32
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

or use 64 random characters from a password manager. The app refuses to start if `APP_PASSWORD` or `SESSION_SECRET` is missing.

After you change `.env`, rebuild the project (see [Updating](#updating)). Stopping and starting the container is not enough.

---

## Install on a Synology NAS (DSM 7.2 or newer)

1. In **File Station**, make a folder for the app, for example `/volume1/docker/popcornhour`, and a folder called `data` inside it. Container Manager will not create folders for you, and the project fails if a path is missing.
2. Download this repository as a ZIP (green **Code** button, then **Download ZIP**), unzip it, and upload the contents into that folder. `Dockerfile` and `docker-compose.yml` should sit directly in `popcornhour`.
3. In that folder, copy `.env.example` to `.env` and fill it in. The file must be called exactly `.env`, with nothing after it.
4. Open `docker-compose.yml` and check these lines:
   - **`ports:`** Change the number on the left to a free port. Avoid 5000 and 5001, which DSM uses. The number on the right stays `8080`.
   - **`user:`** The default is made for another system. On a Synology the simplest setting that works is `user: "0:0"`, which runs the app as root inside the container. If you would rather not, use your own user and group IDs (over SSH, `id your-username` shows them; the first user is often `1026` and the group `users` is `100`, so `user: "1026:100"`) and make sure that user can write to the `data` folder. If the app cannot save anything, the cause is almost always this line.
5. Open **Container Manager**, go to **Project**, and click **Create**. Name it, set the path to your folder, choose to use the existing `docker-compose.yml`, and let it build. The first build takes a few minutes, and a small NAS can be slow.
6. When the container shows as running, open `http://<NAS-IP>:<port>` in a browser and sign in with your `APP_PASSWORD`.

## Install with Docker Compose on any computer

```
cp .env.example .env
# edit .env, and check the ports: and user: lines in docker-compose.yml
docker compose up -d --build
```

The data lives in the `data` folder next to the compose file. Make sure the user set in `docker-compose.yml` can write to it.

---

## Connect your accounts

Go to **Settings, then Sync**. You can connect WeTrakr, Trakt or both. The one marked **Active** is where **Import** reads your library from. The changes you make in the app go to every service you have connected.

### Connect WeTrakr

You do this once, and it needs no workaround.

1. In WeTrakr, open Settings, then API, and create an app. The redirect address can stay as it is.
2. Copy the Client ID and Client Secret into `.env` as `WETRAKR_CLIENT_ID` and `WETRAKR_CLIENT_SECRET`. Both are needed. Then rebuild the project.
3. In Popcornhour, go to Settings, then Sync, and click **Connect** next to WeTrakr. A short code appears.
4. Type that code in at wetrakr.com/activate and approve it. Popcornhour notices on its own. Then run **Import**.

### Connect Trakt

Trakt only allows `http://` redirect addresses for `localhost`. Your NAS has a different address, so the first connection uses a short temporary trick. You do it once, and the connection then keeps working on its own.

**1. Make a Trakt app.** Go to Trakt's *Your Apps* page and create an app named Popcornhour. Trakt may ask you to connect a GitHub account first. Set the redirect address to exactly:

```
http://localhost:8080/api/public/trakt/callback
```

Copy the Client ID into your `.env`, and keep `PUBLIC_URL=http://localhost:8080`. If your app also shows a Client Secret, copy that too. Newer Trakt apps only have a Client ID, and Popcornhour signs in without a secret. Restart the app after changing `.env`. Trakt may show a warning about the `http://` address, and its rules may change over time.

**2. Forward `localhost:8080` on your computer to the app, for a few minutes.**

Windows (PowerShell as administrator, with nothing else using port 8080):

```
netsh interface portproxy add v4tov4 listenaddress=127.0.0.1 listenport=8080 connectaddress=<NAS-IP> connectport=<port>
```

Mac or Linux (needs SSH enabled on the NAS):

```
ssh -N -L 8080:127.0.0.1:<port> <your-user>@<NAS-IP>
```

**3. Do the whole login at `http://localhost:8080`.** Sign in there, go to **Settings, then Sync**, click **Connect** next to Trakt, approve it on Trakt, then run **Import**. Start at `localhost:8080` and finish there. If you begin at the NAS address, the sign-in check fails. If a sign-in was open when the app was updated, start it again.

**4. Remove the forward.** Windows:

```
netsh interface portproxy delete v4tov4 listenaddress=127.0.0.1 listenport=8080
```

On Mac or Linux, close the SSH window. From now on, use the NAS address normally. If Trakt ever says you are not connected, repeat these steps.

### Sending your changes

Every change you make in the app (watched, watchlist, ratings, favourites, lists, Dropped and On hold) waits in a list for each connected service. **Settings, then Sync** shows what is waiting, and you check it before anything is sent.

- Each sync sends up to 50 changes. Removals wait for your tick.
- Opposite changes cancel out, so marking something and undoing it before a sync sends nothing.
- A service you connect later does not get older changes. Use Import to bring its library in.
- Trakt has no On hold, so a show that is On hold is not changed there. Dropped works on both.
- WeTrakr also has **Compare with WeTrakr**, which checks everything in the app against everything on WeTrakr, both ways. You see the list first and can cancel.

---

## Optional extras

**New-season check.** The app can look for new seasons of shows you are watching. Set `CRON_SECRET` and have a scheduler call this once a day (Synology's Task Scheduler can do it):

```
curl -X POST -H "Authorization: Bearer <your CRON_SECRET>" http://<NAS-IP>:<port>/api/public/hooks/check-new-seasons
```

**Release notifications.** Set `HA_WEBHOOK_URL` to a Home Assistant webhook. Once a day, at about 9am Canberra time, Popcornhour checks the movies on your watchlist and sends what has just come out (on a US streaming service for the first time, or a US digital or cinema date). In Home Assistant, an automation with a Webhook trigger can pass it to your phone. **Settings, then Notifications** has a test button.

**Plex.** Set `PLEX_URL` (the server's address with its port) and `PLEX_TOKEN`. A "Now playing" bar then shows what is playing on your Plex server. In **Settings, then Plex** you can also have a movie or episode marked watched here once it is 90% through. That is off to start with. Only the server owner's plays count, unless you list other Plex users in `PLEX_USERS`.

**Other apps.** Set `LIST_API_TOKEN` and give the same value to another app on your network. It can then add a title to one of your lists, take it off, or check whether it is on it (`/api/public/lists/<list id>/items`), and mark a movie watched (`/api/public/watched`). Requests carry `Authorization: Bearer <your token>`. With no token set, both are switched off.

---

## Updating

1. Download the new ZIP and upload the contents into your project folder, choosing **Replace**. If you edited `docker-compose.yml` (ports, `user:`), skip that file so your changes stay. Your `.env` and `data` folder are not in the ZIP, so they are kept. Your whole `.env` is passed to the container, so new settings work even with your own compose file.
2. Open **Container Manager**, go to **Project**, select the project, and choose **Action**, then **Build**. Or run `docker compose up -d --build`. Database changes are applied automatically when the app starts.
3. If you still see the old version, choose **Action**, then **Stop**, then **Clean**, then **Build** again. Clean removes the old container and image, not your data. Then refresh the page in your browser (Ctrl+Shift+R).

## Backups

The app saves backups of your library by itself, daily or weekly (**Settings, then Backup**). It keeps the newest 7, then one a week for 4 more weeks, and makes an extra copy before an import, a sync or a restore. They are in `data/backups`, and **Settings, then Backup** lets you restore one.

For a copy that lives somewhere else, stop the container, then copy the whole `data` folder. It holds `app.db`, which also contains your Trakt and WeTrakr login tokens, so keep copies private. Your library can also be rebuilt by importing from WeTrakr or Trakt again.

---

## Troubleshooting

- **The app starts but nothing can be saved, or the logs mention permissions.** The `user:` line does not match the owner of the `data` folder. See step 4 of the Synology install.
- **Settings says "Add your WeTrakr app key on the server".** `WETRAKR_CLIENT_ID` and `WETRAKR_CLIENT_SECRET` must both be in `.env` with no spaces or quotes, and you must rebuild the project after adding them.
- **No Rotten Tomatoes or IMDb scores.** They need `OMDB_API_KEY`, and `MDBLIST_API_KEY` for the Rotten Tomatoes gaps. Add them to `.env` and rebuild.
- **Changes to `.env` do nothing.** Stopping and starting is not enough. Choose **Action**, then **Build**.
- **I updated the files but still see the old version.** Follow step 3 under Updating.
- **Login works but does not stay signed in.** `PUBLIC_URL` must start with `http://` when you use the app over plain HTTP.
- **After approving Trakt you land on a `state_mismatch` error.** You started at the NAS address and finished at `localhost`. Do the whole connection at `http://localhost:8080`.
- **Trakt says the redirect address is not valid.** The address in your Trakt app must be exactly `http://localhost:8080/api/public/trakt/callback`.
- **A port is already in use.** Pick another free port on the left of `ports:`.
- **The build is very slow or fails on a small NAS.** The build needs a fair amount of memory. Stop other containers while it runs.

## Security

- There is one shared password and no HTTPS. Use it on your home network only.
- Do not expose it to the internet without a reverse proxy that provides HTTPS.
- Keep `.env` and `data/app.db` private. They contain your keys and your WeTrakr and Trakt login tokens.

---

## Credits and licence

Movie and TV data and images come from TMDB, and streaming availability from TMDB is provided by JustWatch. This product uses the TMDB API but is not endorsed or certified by TMDB. Your watch history comes from WeTrakr and Trakt. Optional ratings come from OMDb and MDBList, and plots and links from IMDb and Wikipedia. Some extra features may rely on unofficial endpoints that can stop working.

Released under the MIT licence. See `LICENSE`.
