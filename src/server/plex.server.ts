import { getDb, USER_ID } from "./db.ts";
import { readSetting, writeSetting } from "./backup.server.ts";
import * as lib from "./library.server.ts";
import { listPlays } from "./plays.server.ts";
import { tmdbTitle } from "./public-api.server.ts";
import { trackedAddPlay, trackedMarkEpisodeWatched, trackedUpsertLibraryItem } from "./sync-changes.server.ts";
import { errorText, logError, logInfo } from "./redact.server.ts";
import { phoneNotifyActive, updatePhone } from "./plex-notify.server.ts";

/**
 * Plex: what is playing right now, and (when switched on) marking it watched here once it is nearly finished.
 *
 * Popcornhour asks the Plex server (PLEX_URL, with PLEX_TOKEN) for its playing sessions. While the app is open the
 * Now playing bar asks every few seconds, and each answer is reused for 2 seconds; with nobody looking it still asks
 * every 30 seconds, so a watch is noticed while the app is closed. Plex is on the same network, so this is cheap.
 *
 * Only plays by the people counted are shown and marked: the Plex server's owner, or the Plex user names in
 * PLEX_USERS (comma separated) when that is set.
 *
 * Auto-mark (Settings > Plex, off to start with): when a movie or episode gets to 90% (Plex's own "watched" point)
 * it is marked watched here with the time it got there, as the Watched button does (Watched plus one play; a rewatch
 * when it was already watched), so Sync sends it on. Each play is marked once, and nothing is marked when it was
 * already watched here in the last 6 hours (a restart part-way, or ticked by hand while watching).
 *
 * Which TMDB title it is comes from the ids Plex keeps for the item (tmdb://, else imdb:// or tvdb:// looked up on
 * TMDB). Episodes use Plex's season and episode numbers, which nearly always match TMDB's.
 */

const WATCHED_AT = 0.9; // the share of the runtime after which a play counts as watched (as on Plex)
const FRESH_MS = 2_000; // answers reused for this long
const BACKGROUND_MS = 30_000; // how often to look with nobody watching the bar (auto-mark only)
const PHONE_MS = 5_000; // ... and while the phone notification is on
const RECENT_WATCH_MS = 6 * 60 * 60 * 1000;
const MAX_RECENT = 10;

export type PlexPlayState = "playing" | "paused" | "buffering";

export type NowPlayingItem = {
  /** Plex's session + item, unique per play. */
  id: string;
  mediaType: "movie" | "tv";
  tmdbId: number | null;
  /** The movie's title, or the show's name. */
  title: string;
  season: number | null;
  episode: number | null;
  episodeTitle: string | null;
  year: number | null;
  posterPath: string | null;
  backdropPath: string | null;
  progressMs: number;
  durationMs: number;
  state: PlexPlayState;
  /** Where it is playing ("Living room TV"). */
  player: string | null;
  /** Which Plex player (its id when Plex gives one), for one phone notification per player. */
  playerKey: string;
  user: string | null;
  /** Marked watched here by this play. */
  marked: boolean;
};

export type NowPlaying = {
  configured: boolean;
  ok: boolean;
  problem: string | null;
  items: NowPlayingItem[];
  /** How old the answer is, in ms (the bar moves the progress on by this much). */
  ageMs: number;
  /** Plex users seen playing just now who are not counted (shown in Settings, so PLEX_USERS can be set). */
  otherUsers: string[];
};

export type PlexMark = {
  at: string;
  mediaType: "movie" | "tv";
  tmdbId: number;
  title: string;
  season: number | null;
  episode: number | null;
  rewatch: boolean;
};

// ---------- config ----------

function plexUrl(): string | null {
  const raw = process.env.PLEX_URL?.trim();
  return raw ? raw.replace(/\/+$/, "") : null;
}

function plexToken(): string | null {
  return process.env.PLEX_TOKEN?.trim() || null;
}

export function plexConfigured(): boolean {
  return !!plexUrl() && !!plexToken();
}

/** The Plex user names whose plays count (lower case), or null for "the server's owner only". */
function countedUsers(): Set<string> | null {
  const names = (process.env.PLEX_USERS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return names.length ? new Set(names) : null;
}

export function autoMarkOn(): boolean {
  return readSetting("plex.autoMark") === "1";
}

export function setAutoMark(on: boolean): void {
  writeSetting("plex.autoMark", on ? "1" : "0");
}

// ---------- Plex ----------

type PlexGuid = { id?: string };
type PlexMeta = {
  sessionKey?: string;
  ratingKey?: string;
  grandparentRatingKey?: string;
  type?: string;
  title?: string;
  grandparentTitle?: string;
  parentIndex?: number;
  index?: number;
  year?: number;
  duration?: number;
  viewOffset?: number;
  guid?: string;
  Guid?: PlexGuid[];
  User?: { id?: string | number; title?: string };
  Player?: { title?: string; product?: string; device?: string; state?: string; machineIdentifier?: string };
  Session?: { id?: string };
};

async function plexGet(path: string): Promise<{ MediaContainer?: { Metadata?: PlexMeta[] } }> {
  const base = plexUrl();
  const token = plexToken();
  if (!base || !token) throw new Error("PLEX_URL and PLEX_TOKEN are not set");
  const res = await fetch(`${base}${path}`, {
    // The token goes in a header, never in the address, so it cannot end up in a log line.
    headers: {
      Accept: "application/json",
      "X-Plex-Token": token,
      "X-Plex-Product": "Popcornhour",
      "X-Plex-Client-Identifier": "popcornhour",
    },
    signal: AbortSignal.timeout(6_000),
  });
  if (res.status === 401) throw new Error("Plex refused the token (401). Check PLEX_TOKEN.");
  if (!res.ok) throw new Error(`Plex answered ${res.status}`);
  return (await res.json()) as { MediaContainer?: { Metadata?: PlexMeta[] } };
}

// ---------- which TMDB title ----------

type Ids = { tmdb?: number; imdb?: string; tvdb?: number };

/** The ids in Plex's guids: the new agents' Guid list (tmdb://603) and the old agents' single guid string. */
export function idsFromGuids(guids: (string | undefined)[]): Ids {
  const ids: Ids = {};
  for (const g of guids) {
    if (!g) continue;
    let m = /^tmdb:\/\/(\d+)/.exec(g) ?? /themoviedb:\/\/(\d+)/.exec(g);
    if (m && !ids.tmdb) ids.tmdb = Number(m[1]);
    m = /^imdb:\/\/(tt\d+)/.exec(g) ?? /agents\.imdb:\/\/(tt\d+)/.exec(g);
    if (m && !ids.imdb) ids.imdb = m[1];
    m = /^tvdb:\/\/(\d+)/.exec(g) ?? /thetvdb:\/\/(\d+)/.exec(g);
    if (m && !ids.tvdb) ids.tvdb = Number(m[1]);
  }
  return ids;
}

type Art = { tmdbId: number; title: string | null; posterPath: string | null; backdropPath: string | null; firstAir: string | null; release: string | null };

const artByKey = new Map<string, { art: Art | null; until: number }>();
const DAY_MS = 24 * 60 * 60 * 1000;

async function tmdbFind(id: string, source: "imdb_id" | "tvdb_id", mediaType: "movie" | "tv"): Promise<number | null> {
  const key = process.env.TMDB_API_KEY;
  if (!key) return null;
  const res = await fetch(`https://api.themoviedb.org/3/find/${encodeURIComponent(id)}?api_key=${key}&external_source=${source}`);
  if (!res.ok) return null;
  const j = (await res.json()) as { movie_results?: { id: number }[]; tv_results?: { id: number }[] };
  const hit = mediaType === "movie" ? j.movie_results?.[0] : j.tv_results?.[0];
  return hit?.id ?? null;
}

/**
 * The TMDB title (and its artwork) behind a Plex item: the movie, or the show an episode belongs to. `plexKey` is the
 * movie's or the show's ratingKey; its guids are read from Plex once and kept a day.
 */
async function resolve(plexKey: string, mediaType: "movie" | "tv", sessionGuids: (string | undefined)[]): Promise<Art | null> {
  const cached = artByKey.get(plexKey);
  if (cached && cached.until > Date.now()) return cached.art;
  let ids = idsFromGuids(sessionGuids);
  if (!ids.tmdb && !ids.imdb && !ids.tvdb) {
    try {
      const j = await plexGet(`/library/metadata/${encodeURIComponent(plexKey)}?includeGuids=1`);
      const m = j.MediaContainer?.Metadata?.[0];
      ids = idsFromGuids([m?.guid, ...(m?.Guid ?? []).map((g) => g.id)]);
    } catch (e) {
      // Kept as a miss for a minute, so a failing lookup is not repeated (and logged) every few seconds.
      logError("[plex] could not read the item's ids", e);
      artByKey.set(plexKey, { art: null, until: Date.now() + 60_000 });
      return null;
    }
  }
  let tmdbId = ids.tmdb ?? null;
  if (!tmdbId && ids.imdb) tmdbId = await tmdbFind(ids.imdb, "imdb_id", mediaType);
  if (!tmdbId && ids.tvdb) tmdbId = await tmdbFind(String(ids.tvdb), "tvdb_id", mediaType);
  let art: Art | null = null;
  if (tmdbId) {
    const t = await tmdbTitle(mediaType, tmdbId);
    art = {
      tmdbId,
      title: t?.title ?? t?.name ?? null,
      posterPath: t?.poster_path ?? null,
      backdropPath: t?.backdrop_path ?? null,
      firstAir: t?.first_air_date ?? null,
      release: t?.release_date ?? null,
    };
  }
  // A miss is asked again sooner (the item may be fixed up in Plex, or TMDB may have been down).
  artByKey.set(plexKey, { art, until: Date.now() + (art ? DAY_MS : 10 * 60 * 1000) });
  return art;
}

// ---------- the sessions ----------

const marked = new Set<string>(); // plays already marked (or found already watched), by NowPlayingItem.id
const arts = new Map<string, Art>(); // the TMDB title behind each play now showing, by NowPlayingItem.id

let last: { at: number; value: NowPlaying } | null = null;
let inFlight: Promise<NowPlaying> | null = null;

const EMPTY: NowPlaying = { configured: false, ok: false, problem: null, items: [], ageMs: 0, otherUsers: [] };

function counts(m: PlexMeta, names: Set<string> | null): boolean {
  if (!m.User) return true; // a server that does not say whose play it is: only the owner uses it
  if (names) return names.has((m.User.title ?? "").toLowerCase());
  return String(m.User.id) === "1"; // Plex gives the server's owner the id 1
}

function playState(s: string | undefined): PlexPlayState {
  return s === "paused" ? "paused" : s === "buffering" ? "buffering" : "playing";
}

async function fetchNowPlaying(): Promise<NowPlaying> {
  if (!plexConfigured()) return EMPTY;
  try {
    const j = await plexGet("/status/sessions");
    const names = countedUsers();
    const items: NowPlayingItem[] = [];
    const others = new Set<string>();
    for (const m of j.MediaContainer?.Metadata ?? []) {
      if (m.type !== "movie" && m.type !== "episode") continue; // music, photos, trailers
      if (!counts(m, names)) {
        if (m.User?.title) others.add(m.User.title);
        continue;
      }
      const mediaType = m.type === "movie" ? "movie" : "tv";
      const id = `${m.sessionKey ?? m.Session?.id ?? "?"}:${m.ratingKey ?? "?"}`;
      const plexKey = mediaType === "movie" ? m.ratingKey : m.grandparentRatingKey;
      let art: Art | null = null;
      if (plexKey) {
        // The session's own guids are the episode's, not the show's, so an episode always asks for the show's.
        art = await resolve(plexKey, mediaType, mediaType === "movie" ? [m.guid, ...(m.Guid ?? []).map((g) => g.id)] : []);
      }
      if (art) arts.set(id, art);
      items.push({
        id,
        mediaType,
        tmdbId: art?.tmdbId ?? null,
        title: (mediaType === "movie" ? m.title : m.grandparentTitle) ?? art?.title ?? "Unknown",
        season: mediaType === "tv" ? (m.parentIndex ?? null) : null,
        episode: mediaType === "tv" ? (m.index ?? null) : null,
        episodeTitle: mediaType === "tv" ? (m.title ?? null) : null,
        year: m.year ?? null,
        posterPath: art?.posterPath ?? null,
        backdropPath: art?.backdropPath ?? null,
        progressMs: Math.max(0, m.viewOffset ?? 0),
        durationMs: Math.max(0, m.duration ?? 0),
        state: playState(m.Player?.state),
        player: m.Player?.title || m.Player?.device || m.Player?.product || null,
        playerKey: m.Player?.machineIdentifier || m.Player?.title || m.Player?.device || id,
        user: m.User?.title ?? null,
        marked: marked.has(id),
      });
    }
    // Forget plays that have finished.
    // (A play that comes back after being forgotten is still not marked twice: see RECENT_WATCH_MS.)
    const showing = new Set(items.map((i) => i.id));
    for (const id of arts.keys()) if (!showing.has(id)) arts.delete(id);
    for (const id of marked) if (!showing.has(id)) marked.delete(id);
    const value: NowPlaying = { configured: true, ok: true, problem: null, items, ageMs: 0, otherUsers: [...others] };
    await autoMark(value);
    updatePhone(value);
    return value;
  } catch (e) {
    const value = { ...EMPTY, configured: true, problem: plainProblem(e) };
    updatePhone(value);
    return value;
  }
}

/** Why Plex could not be asked, in a line for the Settings page (no stack traces). */
function plainProblem(e: unknown): string {
  const text = errorText(e);
  if (/TimeoutError|aborted due to timeout/i.test(text)) return `${plexUrl()} didn't answer in time.`;
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|fetch failed/i.test(text)) {
    return `Couldn't connect to ${plexUrl()}. Is Plex running, and is PLEX_URL right?`;
  }
  return e instanceof Error ? e.message : text.split("\n")[0];
}

/** What is playing now (an answer up to 2 seconds old). */
export async function getNowPlaying(): Promise<NowPlaying> {
  if (!plexConfigured()) return EMPTY;
  const now = Date.now();
  if (last && now - last.at < FRESH_MS) return { ...last.value, ageMs: now - last.at };
  if (!inFlight) {
    inFlight = fetchNowPlaying()
      .then((value) => {
        last = { at: Date.now(), value };
        return value;
      })
      .finally(() => (inFlight = null));
  }
  const value = await inFlight;
  return { ...value, ageMs: Math.max(0, Date.now() - (last?.at ?? Date.now())) };
}

// ---------- marking watched ----------

function latestWatch(mediaType: "movie" | "tv", tmdbId: number, season: number | null, episode: number | null): number | null {
  let latest: number | null = null;
  const consider = (iso: string | null | undefined) => {
    const t = iso ? Date.parse(iso) : NaN;
    if (Number.isFinite(t) && (latest == null || t > latest)) latest = t;
  };
  if (mediaType === "movie") {
    const row = lib.getLibraryItem(USER_ID, "movie", tmdbId);
    if (row?.status === "completed") consider(row.watched_at);
    for (const p of listPlays(USER_ID, { mediaType: "movie", tmdbId })) consider(p.watched_at);
  } else if (season != null && episode != null) {
    const ep = getDb()
      .prepare(
        `SELECT watched_at FROM episode_progress WHERE user_id = ? AND tv_tmdb_id = ? AND season_number = ? AND episode_number = ?`,
      )
      .get(USER_ID, tmdbId, season, episode) as { watched_at: string } | undefined;
    consider(ep?.watched_at);
    for (const p of listPlays(USER_ID, { mediaType: "tv", tmdbId, seasonNumber: season, episodeNumber: episode })) consider(p.watched_at);
  }
  return latest;
}

async function autoMark(np: NowPlaying): Promise<void> {
  if (!autoMarkOn()) return;
  for (const item of np.items) {
    if (marked.has(item.id) || !item.tmdbId || !item.durationMs) continue;
    if (item.progressMs / item.durationMs < WATCHED_AT) continue;
    if (item.mediaType === "tv" && (item.season == null || item.episode == null)) continue;
    marked.add(item.id); // first, so a failure is not retried every few seconds
    item.marked = true;
    try {
      const art = arts.get(item.id) ?? null;
      const before = latestWatch(item.mediaType, item.tmdbId, item.season, item.episode);
      if (before != null && Date.now() - before < RECENT_WATCH_MS) {
        logInfo(`[plex] ${label(item)} was already marked watched in the last 6 hours: left as it is`);
        continue;
      }
      const rewatch = before != null;
      const watchedAt = new Date().toISOString();
      if (item.mediaType === "movie") markMovie(item, art, watchedAt);
      else await markEpisode(item, art, watchedAt);
      remember({
        at: watchedAt,
        mediaType: item.mediaType,
        tmdbId: item.tmdbId,
        title: item.title,
        season: item.season,
        episode: item.episode,
        rewatch,
      });
      logInfo(`[plex] marked ${label(item)} watched${rewatch ? " (rewatch)" : ""}`);
    } catch (e) {
      logError("[plex] could not mark a play watched", e, item.mediaType, item.tmdbId);
    }
  }
}

function label(i: { title: string; season: number | null; episode: number | null }): string {
  return i.season != null ? `${i.title} S${i.season}E${i.episode}` : i.title;
}

/** As the movie page's Watched button: Watched with this date and one play (a rewatch moves the date on). */
function markMovie(item: NowPlayingItem, art: Art | null, watchedAt: string): void {
  const tmdbId = item.tmdbId!;
  const row = lib.getLibraryItem(USER_ID, "movie", tmdbId);
  trackedUpsertLibraryItem(USER_ID, {
    mediaType: "movie",
    tmdbId,
    title: row?.title ?? art?.title ?? item.title,
    posterPath: row?.poster_path ?? art?.posterPath ?? null,
    backdropPath: row?.backdrop_path ?? art?.backdropPath ?? null,
    releaseDate: row?.release_date ?? art?.release ?? null,
    status: "completed",
    watchedAt,
  });
  trackedAddPlay(USER_ID, { mediaType: "movie", tmdbId, watchedAt });
}

/**
 * As ticking the episode on its season page: the tick with this date and one play (a rewatch adds a play only). A
 * show that is not in the library yet is added to it, so it shows under Watching; the daily rule then moves it on.
 */
async function markEpisode(item: NowPlayingItem, art: Art | null, watchedAt: string): Promise<void> {
  const tmdbId = item.tmdbId!;
  const season = item.season!;
  const episode = item.episode!;
  if (!lib.getLibraryItem(USER_ID, "tv", tmdbId)) {
    trackedUpsertLibraryItem(USER_ID, {
      mediaType: "tv",
      tmdbId,
      title: art?.title ?? item.title,
      posterPath: art?.posterPath ?? null,
      backdropPath: art?.backdropPath ?? null,
      releaseDate: art?.firstAir ?? null,
      status: "watching",
    });
  }
  const ticked = getDb()
    .prepare(`SELECT 1 FROM episode_progress WHERE user_id = ? AND tv_tmdb_id = ? AND season_number = ? AND episode_number = ?`)
    .get(USER_ID, tmdbId, season, episode);
  if (!ticked) trackedMarkEpisodeWatched(USER_ID, { tvTmdbId: tmdbId, seasonNumber: season, episodeNumber: episode, watchedAt });
  trackedAddPlay(USER_ID, { mediaType: "tv", tmdbId, seasonNumber: season, episodeNumber: episode, watchedAt });
  const { refreshShowStatus } = await import("./tv-status.server.ts");
  await refreshShowStatus(USER_ID, tmdbId);
}

function remember(m: PlexMark): void {
  const list = recentMarks();
  list.unshift(m);
  writeSetting("plex.recent", JSON.stringify(list.slice(0, MAX_RECENT)));
}

export function recentMarks(): PlexMark[] {
  try {
    const raw = readSetting("plex.recent");
    return raw ? (JSON.parse(raw) as PlexMark[]) : [];
  } catch {
    return [];
  }
}

// ---------- in the background ----------

const g = globalThis as { __popcornhourPlexTimer?: boolean };

/**
 * Looks at Plex with the app closed: every 5 seconds while the phone notification is on (so it shows and goes
 * soon after play / stop), else every 30 seconds while auto-mark is on, else not at all.
 */
export function startPlexWatcher(): void {
  if (g.__popcornhourPlexTimer) return;
  g.__popcornhourPlexTimer = true;
  let lastLook = 0;
  setInterval(() => {
    if (!plexConfigured()) return;
    const every = phoneNotifyActive() ? PHONE_MS : autoMarkOn() ? BACKGROUND_MS : null;
    if (!every || Date.now() - lastLook < every - 500) return;
    lastLook = Date.now();
    getNowPlaying().catch((e) => logError("[plex] background check failed", e));
  }, PHONE_MS).unref();
}
