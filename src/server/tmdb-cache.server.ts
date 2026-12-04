import { getDb, nowIso, transaction } from "./db.ts";

// A tiny read-through cache for small TMDB answers, stored in SQLite (table tmdb_cache).
// Keys are "<kind>:<media>:<id>", e.g. "score:movie:603". Values are JSON.

const CHUNK = 500; // keeps each IN (...) well under SQLite's variable limit

/**
 * Cached values younger than `ttlMs`, by key. Keys that are missing, expired or unreadable are left out. `ttlMs` can
 * be a function of the value, for answers that should be checked again sooner (see getMoviesAvailability).
 */
export function getCachedMany<T>(
  keys: string[],
  ttlMs: number | ((value: T) => number),
  now = Date.now(),
): Map<string, T> {
  const out = new Map<string, T>();
  for (const [key, { value, fetchedAt }] of getCachedEntries<T>(keys)) {
    const ttl = typeof ttlMs === "function" ? ttlMs(value) : ttlMs;
    if (now - fetchedAt > ttl) continue;
    out.set(key, value);
  }
  return out;
}

/**
 * Every cached value with the time it was stored, by key, however old (for callers that show an old answer while
 * getting a new one). Keys that are missing or unreadable are left out.
 */
export function getCachedEntries<T>(keys: string[]): Map<string, { value: T; fetchedAt: number }> {
  const out = new Map<string, { value: T; fetchedAt: number }>();
  const db = getDb();
  for (let i = 0; i < keys.length; i += CHUNK) {
    const part = keys.slice(i, i + CHUNK);
    const rows = db
      .prepare(`SELECT key, data, fetched_at FROM tmdb_cache WHERE key IN (${part.map(() => "?").join(",")})`)
      .all(...part) as { key: string; data: string; fetched_at: string }[];
    for (const r of rows) {
      try {
        out.set(r.key, { value: JSON.parse(r.data) as T, fetchedAt: Date.parse(r.fetched_at) });
      } catch {
        // unreadable: treated as a miss and overwritten on the next save
      }
    }
  }
  return out;
}

/** Store (or replace) several values at once, all stamped with the same fetch time. */
export function setCachedMany(entries: [key: string, value: unknown][]): void {
  if (!entries.length) return;
  const stmt = getDb().prepare(
    `INSERT INTO tmdb_cache (key, data, fetched_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at`,
  );
  const at = nowIso();
  transaction(() => {
    for (const [key, value] of entries) stmt.run(key, JSON.stringify(value), at);
  });
}

/** Forget these keys (their next read is a miss). */
export function deleteCached(keys: string[]): void {
  const db = getDb();
  for (let i = 0; i < keys.length; i += CHUNK) {
    const part = keys.slice(i, i + CHUNK);
    db.prepare(`DELETE FROM tmdb_cache WHERE key IN (${part.map(() => "?").join(",")})`).run(...part);
  }
}

/** One cached value with the time it was stored, for callers that decide freshness themselves. */
export function getCachedEntry<T>(key: string): { value: T; fetchedAt: number } | null {
  const row = getDb().prepare(`SELECT data, fetched_at FROM tmdb_cache WHERE key = ?`).get(key) as
    | { data: string; fetched_at: string }
    | undefined;
  if (!row) return null;
  try {
    return { value: JSON.parse(row.data) as T, fetchedAt: Date.parse(row.fetched_at) };
  } catch {
    return null; // unreadable: treated as a miss and overwritten on the next save
  }
}
