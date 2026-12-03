import { readSetting, writeSetting } from "./backup.server.ts";
import { publicUrl } from "./config.server.ts";
import { logError } from "./redact.server.ts";
import type { NowPlaying, NowPlayingItem } from "./plex.server.ts";

/**
 * The phone notification while something plays on Plex: a pinned Android "Live Update" (Home Assistant companion
 * app, Android 16+) with the poster, the title, the episode and device, a progress bar, and a countdown to the end
 * that the phone runs by itself. It is updated in place and removed when the play stops.
 *
 * Popcornhour posts { title, message, data } to HA_NOW_PLAYING_WEBHOOK_URL; a Home Assistant automation passes
 * those three straight on to notify.mobile_app_<phone> (title, message, data). Removing it is the companion app's
 * own command: message "clear_notification" with the same tag.
 *
 * Home Assistant allows 500 notifications per phone per day (clearing does not count), so an update is only sent
 * when something changes (a new play or episode, play / pause, marked watched, a jump in the timeline) and every 3
 * minutes while playing, for the progress bar. The countdown ticks on the phone in between.
 *
 * One notification per Plex player (the TV, the phone, ...), so the next episode on the same TV replaces it in place.
 * The tags showing are kept in app_settings, so one left behind by a restart is still removed.
 */

const REFRESH_MS = 3 * 60 * 1000;
const SEEK_MS = 60 * 1000; // a jump in the timeline bigger than this is sent at once
const GONE_POLLS = 2; // a play missing from this many answers in a row has stopped (Plex can skip one)
const PLEX_DOWN_MS = 2 * 60 * 1000; // with Plex unreachable this long, the notifications are removed
const CHANNEL = "Popcornhour now playing";

export function nowPlayingWebhook(): string | null {
  return process.env.HA_NOW_PLAYING_WEBHOOK_URL?.trim() || null;
}

export function phoneNotifyOn(): boolean {
  return readSetting("plex.notify") === "1";
}

export function setPhoneNotify(on: boolean): void {
  writeSetting("plex.notify", on ? "1" : "0");
  if (!on) void clearAll();
}

/** Whether the server should keep looking at Plex for the notification (it then looks every 5 seconds). */
export function phoneNotifyActive(): boolean {
  return !!nowPlayingWebhook() && phoneNotifyOn();
}

type HaMessage = { title?: string; message: string; data: Record<string, unknown> };

// Sends one at a time, in order, so an update never arrives after the clear that follows it.
let queue: Promise<void> = Promise.resolve();

function post(msg: HaMessage): Promise<void> {
  const url = nowPlayingWebhook();
  if (!url) return Promise.resolve();
  queue = queue
    .then(async () => {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(msg),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Home Assistant answered ${res.status}`);
    })
    .catch((e) => logError("[plex] phone notification failed", e));
  return queue;
}

// ---------- what the notification says ----------

function minutesLeft(ms: number): string {
  const min = Math.max(0, Math.ceil(ms / 60_000));
  return min < 60 ? `${min}m left` : `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, "0")}m left`;
}

const clockTime = new Intl.DateTimeFormat("en-AU", {
  timeZone: "Australia/Sydney",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function pagePath(i: NowPlayingItem): string | null {
  if (!i.tmdbId) return null;
  if (i.mediaType === "tv" && i.season != null && i.episode != null) {
    return `/tv/${i.tmdbId}/season/${i.season}/episode/${i.episode}`;
  }
  return `/${i.mediaType}/${i.tmdbId}`;
}

export function tagFor(playerKey: string): string {
  return `popcornhour-playing-${playerKey.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "plex"}`;
}

/** The notification for a play, as Home Assistant's notify action takes it. */
export function buildPlaying(i: NowPlayingItem, nowMs = Date.now()): HaMessage {
  const paused = i.state === "paused";
  const leftMs = Math.max(0, i.durationMs - i.progressMs);
  const what =
    i.mediaType === "tv" && i.season != null
      ? `S${i.season} · E${i.episode}${i.episodeTitle ? ` · ${i.episodeTitle}` : ""}`
      : i.year
        ? String(i.year)
        : null;
  // When it will finish, on the clock in Canberra ("Ends at 14:15"). Not while paused: the end then keeps moving.
  const endsAt = !paused && i.durationMs > 0 ? `Ends at ${clockTime.format(new Date(nowMs + leftMs))}` : null;
  const parts = [paused ? "Paused" : null, what, i.player, endsAt, i.marked ? "Marked watched ✓" : null].filter(Boolean);
  const base = publicUrl();
  const path = pagePath(i);
  const data: Record<string, unknown> = {
    tag: tagFor(i.playerKey),
    live_update: true, // Android 16: pinned, with a chip in the status bar
    persistent: true, // cannot be swiped away
    sticky: "true", // stays when tapped
    alert_once: true, // updates are silent
    channel: CHANNEL,
    importance: "low",
    visibility: "public",
    notification_icon: paused ? "mdi:pause" : "mdi:play",
    priority: "high", // delivered at once, even with the screen off
    ttl: 0,
  };
  if (i.durationMs > 0) {
    data.progress = Math.round(i.progressMs / 1000);
    data.progress_max = Math.round(i.durationMs / 1000);
  }
  if (!paused && i.durationMs > 0) {
    // A countdown to the end, run by the phone. With no critical_text the status-bar chip shows it ticking down;
    // on the user's Pixel (Android 16) a critical_text was shown in the chip instead, frozen until the next update.
    data.chronometer = true;
    data.when = Math.round((nowMs + leftMs) / 1000);
  } else {
    data.critical_text = paused ? "Paused" : minutesLeft(leftMs);
  }
  if (i.posterPath) data.icon_url = `https://image.tmdb.org/t/p/w342${i.posterPath}`;
  if (base && path) data.clickAction = `${base}${path}`;
  return { title: i.title, message: parts.join(" · ") || "Playing on Plex", data };
}

// ---------- keeping the phone in step with Plex ----------

type Sent = { key: string; at: number; progressMs: number; playing: boolean; missing: number };

const sent = new Map<string, Sent>(); // by tag
let plexDownSince: number | null = null;
let restored = false;

function saveTags(): void {
  writeSetting("plex.notifyTags", JSON.stringify([...sent.keys()]));
}

/** Tags a previous run left showing (removed once they are not playing). */
function restore(): void {
  if (restored) return;
  restored = true;
  try {
    for (const tag of JSON.parse(readSetting("plex.notifyTags") ?? "[]") as string[]) {
      sent.set(tag, { key: "", at: 0, progressMs: 0, playing: false, missing: 0 });
    }
  } catch {
    /* nothing kept */
  }
}

function clear(tag: string): Promise<void> {
  sent.delete(tag);
  return post({ message: "clear_notification", data: { tag } });
}

async function clearAll(): Promise<void> {
  restore();
  const tags = [...sent.keys()];
  for (const t of tags) void clear(t);
  saveTags();
  await queue;
}

/** Called with every answer from Plex: shows, updates or removes the notifications. */
export function updatePhone(np: NowPlaying): void {
  if (!phoneNotifyActive()) return;
  restore();
  const now = Date.now();
  if (!np.ok) {
    plexDownSince ??= now;
    if (now - plexDownSince > PLEX_DOWN_MS && sent.size) void clearAll();
    return;
  }
  plexDownSince = null;

  const showing = new Set<string>();
  for (const item of np.items) {
    const tag = tagFor(item.playerKey);
    if (showing.has(tag)) continue; // two plays on one player: the first wins
    showing.add(tag);
    const key = `${item.id}|${item.state}|${item.marked}`;
    const prev = sent.get(tag);
    const playing = item.state !== "paused";
    let due = !prev || prev.key !== key;
    if (!due && playing && prev) {
      if (now - prev.at >= REFRESH_MS) due = true;
      // Where the countdown thinks it is, against where Plex says: a jump means a seek.
      const expected = prev.progressMs + (prev.playing ? now - prev.at : 0);
      if (Math.abs(expected - item.progressMs) > SEEK_MS) due = true;
    }
    if (due) {
      sent.set(tag, { key, at: now, progressMs: item.progressMs, playing, missing: 0 });
      void post(buildPlaying(item, now));
    } else if (prev) {
      prev.missing = 0;
    }
  }
  for (const [tag, s] of sent) {
    if (showing.has(tag)) continue;
    s.missing++;
    if (s.missing >= GONE_POLLS) void clear(tag);
  }
  saveTags();
}

/** Settings' test: a 90-second countdown notification, removed after it runs out. */
export async function sendPhoneTest(): Promise<void> {
  if (!nowPlayingWebhook()) throw new Error("HA_NOW_PLAYING_WEBHOOK_URL is not set");
  const durationMs = 120_000;
  const item: NowPlayingItem = {
    id: "test",
    mediaType: "movie",
    tmdbId: null,
    title: "Popcornhour test",
    season: null,
    episode: null,
    episodeTitle: null,
    year: null,
    posterPath: null,
    backdropPath: null,
    progressMs: 30_000,
    durationMs,
    state: "playing",
    player: "This is how Now playing will look",
    playerKey: "test",
    user: null,
    marked: false,
  };
  const msg = buildPlaying(item);
  const res = await fetch(nowPlayingWebhook()!, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(msg),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Home Assistant answered ${res.status}`);
  setTimeout(() => void post({ message: "clear_notification", data: { tag: tagFor("test") } }), 90_000).unref();
}
