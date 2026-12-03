import { getDb } from "./db.ts";
import { logError, logInfo } from "./redact.server.ts";

/**
 * Keeps the "can it be watched at home yet" answers (getMoviesAvailability, saved 6 hours, or an hour for a film whose
 * digital date is near) fresh in the background, so the Library's Unwatched and Upcoming pills, and a list's
 * Released / Upcoming pills, rarely meet an old answer. Once an hour (and a few minutes after the server starts) the
 * answers that are missing or due within the next 70 minutes are looked up again, four at a time.
 *
 * Which movies: every movie in the library not marked watched (what the Library asks for), and every movie on a list
 * from this year or last year, or with no date (what a list asks for; older ones always count as released).
 */

const TICK_MS = 60 * 60 * 1000;
const FIRST_TICK_MS = 150 * 1000;
/** Asks this much before an answer expires, so with an hourly tick none is ever old when the Library opens. */
const EARLY_MS = 70 * 60 * 1000;

function moviesToKeepFresh(): number[] {
  const fromYear = String(new Date().getFullYear() - 1);
  const rows = getDb()
    .prepare(
      `SELECT tmdb_id FROM library_items WHERE media_type = 'movie' AND status != 'completed'
       UNION
       SELECT tmdb_id FROM list_items
        WHERE media_type = 'movie' AND (release_date IS NULL OR release_date = '' OR substr(release_date, 1, 4) >= ?)`,
    )
    .all(fromYear) as { tmdb_id: number }[];
  return rows.map((r) => r.tmdb_id);
}

let running = false;

async function tick(): Promise<void> {
  if (!process.env.TMDB_API_KEY || running) return;
  running = true;
  try {
    const { moviesAvailabilityDue, refreshMoviesAvailability } = await import("@/lib/tmdb.functions");
    const due = await moviesAvailabilityDue(moviesToKeepFresh(), EARLY_MS);
    if (!due.length) return;
    const started = Date.now();
    const { asked, saved } = await refreshMoviesAvailability(due);
    logInfo(`[availability] refreshed ${saved} of ${asked} movies in ${Math.round((Date.now() - started) / 1000)}s`);
  } finally {
    running = false;
  }
}

const g = globalThis as { __popcornhourAvailabilityTimer?: boolean };

/** Starts the hourly timer once per server process (called when the database is first opened). */
export function startAvailabilityScheduler(): void {
  if (g.__popcornhourAvailabilityTimer) return;
  g.__popcornhourAvailabilityTimer = true;
  const run = () => {
    tick().catch((e) => logError("[availability] background refresh failed", e));
  };
  setTimeout(run, FIRST_TICK_MS).unref();
  setInterval(run, TICK_MS).unref();
}
