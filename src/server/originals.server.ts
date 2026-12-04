import { deleteCached, getCachedEntries, getCachedEntry, setCachedMany } from "./tmdb-cache.server.ts";
import { buildWikiIndex, ORIGINAL_KEYS, titleKey, type OriginalKey, type WikiFilm, type WikiIndex } from "./originals-wiki.server.ts";
import { normTitle } from "./title-match.server.ts";
import { serviceKey } from "./providers.server.ts";
import { logError, logInfo } from "./redact.server.ts";

/**
 * Is a movie a streaming service's own film ("Netflix Original")? Four clues, all from US data:
 *
 *   1. Wikipedia's list of that service's original films has it (originals-wiki.server.ts). Matched by the film's
 *      Wikidata item, which TMDB records; a list row with no article is matched by title and year (±1), and then
 *      only when clue 2 or 3 points at the same service, as two films can share a title.
 *   2. The service made it (one of TMDB's production companies is Netflix, Apple Studios, Amazon MGM Studios...).
 *   3. It streams on that service.
 *   4. It cannot be rented or bought.
 *
 * Clue 1 decides on its own. Without it, clues 2, 3 and 4 must all hold: Amazon and Apple also make cinema films,
 * which are then sold and rented like any other. "Exclusive" (shown as "Only on Netflix") means no other service
 * streams it and it is not for rent or sale.
 */

export type { OriginalKey } from "./originals-wiki.server.ts";

export type OriginalInfo = {
  service: OriginalKey;
  /** The service's name: "Netflix". */
  name: string;
  /** "Netflix Original". */
  label: string;
  /** TMDB logo path of the service. */
  logo: string | null;
  /** Streams only there and cannot be rented or bought (in the US). */
  exclusive: boolean;
  /** "list" = on Wikipedia's list; "studio" = made by the service and only streamed there. */
  why: "list" | "studio";
};

/**
 * Each service: its name, the label, how TMDB names it as a provider (after serviceKey), and the TMDB production
 * company names that mean "made by it" (null: the list alone decides).
 */
export const ORIGINAL_SERVICES: Record<
  OriginalKey,
  { name: string; label: string; provider: RegExp; company: RegExp | null }
> = {
  netflix: { name: "Netflix", label: "Netflix Original", provider: /^netflix\b/, company: /^netflix( animation| studios)?$/i },
  apple: { name: "Apple TV", label: "Apple Original", provider: /^apple tv\b/, company: /^apple (original films|studios|tv\+?)$/i },
  prime: {
    name: "Prime Video",
    label: "Prime Video Original",
    provider: /^(amazon )?prime video\b/,
    company: /^amazon (studios|mgm studios|content services|prime video)$/i,
  },
  // Disney+ films are made by Disney's studios, which also make cinema films: the list alone decides.
  disney: { name: "Disney+", label: "Disney+ Original", provider: /^disney plus\b/, company: null },
  hbo: { name: "HBO Max", label: "HBO Max Original", provider: /^(hbo )?max\b/, company: /^hbo max$/i },
  paramount: { name: "Paramount+", label: "Paramount+ Original", provider: /^paramount plus\b/, company: /^paramount\+$/i },
  peacock: { name: "Peacock", label: "Peacock Original", provider: /^peacock\b/, company: /^peacock$/i },
  hulu: { name: "Hulu", label: "Hulu Original", provider: /^hulu\b/, company: /^hulu( originals)?$/i },
  mgm: { name: "MGM+", label: "MGM+ Original", provider: /^mgm plus\b/, company: /^mgm\+$/i },
  starz: { name: "Starz", label: "Starz Original", provider: /^starz\b/, company: /^starz( originals)?$/i },
};

/** A service this version knows (an index read by another version may name one it does not). */
const known = (s: string | null | undefined): s is OriginalKey => !!s && s in ORIGINAL_SERVICES;

const KEYS = Object.keys(ORIGINAL_SERVICES) as OriginalKey[];

/** Which service a TMDB provider name is, if one of these. */
function serviceOfProvider(name: string): OriginalKey | null {
  const k = serviceKey(name);
  return KEYS.find((s) => ORIGINAL_SERVICES[s].provider.test(k)) ?? null;
}

// ---------------------------------------------------------------------------------------------------------------
// The Wikipedia index: rebuilt every 3 days in the background (see startOriginalsScheduler), kept in tmdb_cache.
// Every 3 (not 7) so a release date announced on a list (or a month narrowed to a day) reaches the Calendar soon.

const INDEX_KEY = "originals:wiki";
const INDEX_TTL_MS = 3 * 24 * 60 * 60 * 1000;
/** After a failed build, the next try. */
const INDEX_RETRY_MS = 6 * 60 * 60 * 1000;

type StoredIndex = { index: WikiIndex; failed: OriginalKey[] };

// Kept in memory once read (it is a few hundred KB of JSON); dropped when a new one is saved.
let indexMemo: { value: StoredIndex; fetchedAt: number } | null = null;

/** The last index built, however old; null before the first build. */
function loadIndex(): { value: StoredIndex; fetchedAt: number } | null {
  indexMemo ??= getCachedEntry<StoredIndex>(INDEX_KEY);
  return indexMemo;
}

let building: Promise<void> | null = null;
/** When the last build started, so a failing Wikipedia is not asked again on every page view. */
let lastBuildAt = 0;

/** Builds the index now (once at a time). A service that failed keeps its films from the last good build. */
export function rebuildWikiIndex(): Promise<void> {
  building ??= (async () => {
    lastBuildAt = Date.now();
    const started = Date.now();
    try {
      const { index, failed } = await buildWikiIndex();
      const old = getCachedEntry<StoredIndex>(INDEX_KEY)?.value.index;
      if (old && failed.length) {
        for (const [q, s] of Object.entries(old.byItem)) if (failed.includes(s)) index.byItem[q] ??= s;
        for (const [t, s] of Object.entries(old.byTitle)) if (failed.includes(s)) index.byTitle[t] ??= s;
        for (const s of failed) index.counts[s] = old.counts[s];
        index.upcoming!.push(...(old.upcoming ?? []).filter((u) => failed.includes(u.service)));
      }
      setCachedMany([[INDEX_KEY, { index, failed } satisfies StoredIndex]]);
      indexMemo = null;
      await refreshCatalog(index);
      const c = index.counts;
      logInfo(
        `[originals] Wikipedia lists read in ${Math.round((Date.now() - started) / 1000)}s: ` +
          KEYS.map((k) => `${k} ${c[k]}`).join(", ") +
          (failed.length ? `; could not read ${failed.join(", ")}` : ""),
      );
    } catch (e) {
      logError("[originals] reading the Wikipedia lists failed", e);
    } finally {
      building = null;
    }
  })();
  return building;
}

// ---------------------------------------------------------------------------------------------------------------
// One movie's answer.

type RawProvider = { provider_id: number; provider_name: string; logo_path: string | null; display_priority?: number };

export type TmdbMovie = {
  title?: string;
  original_title?: string;
  release_date?: string;
  production_companies?: { name: string }[];
  external_ids?: { wikidata_id?: string | null };
  "watch/providers"?: {
    results?: Record<string, { flatrate?: RawProvider[]; rent?: RawProvider[]; buy?: RawProvider[] }>;
  };
};

/** The decision itself, from one TMDB answer and the index (null before the first build). */
export function decideOriginal(
  m: TmdbMovie,
  index: WikiIndex | null,
  logos: Map<OriginalKey, string>,
  /** The service whose list this exact TMDB movie was matched from for the Calendar (see refreshCatalog), if any. */
  matched: OriginalKey | null = null,
): OriginalInfo | null {
  const us = m["watch/providers"]?.results?.US;
  const flat = us?.flatrate ?? [];
  const forSale = (us?.rent?.length ?? 0) + (us?.buy?.length ?? 0) > 0;
  const streamsOn = new Set(flat.map((p) => serviceOfProvider(p.provider_name)).filter((s): s is OriginalKey => !!s));
  const madeBy =
    KEYS.find((s) => {
      const re = ORIGINAL_SERVICES[s].company;
      return re && (m.production_companies ?? []).some((c) => re.test(c.name.trim()));
    }) ?? null;

  let service: OriginalKey | null = null;
  let why: OriginalInfo["why"] = "list";
  const qid = m.external_ids?.wikidata_id;
  if (index && qid && known(index.byItem[qid])) service = index.byItem[qid];
  // A coming film TMDB has no Wikidata item for yet, and no service or studio to back a title match: the Calendar
  // already matched it to this movie from the list.
  if (!service && known(matched)) service = matched;
  if (!service && index) {
    const year = Number(m.release_date?.slice(0, 4));
    const titles = [...new Set([m.title, m.original_title].filter((t): t is string => !!t))];
    if (year) {
      outer: for (const t of titles) {
        for (const y of [year, year + 1, year - 1]) {
          const s = index.byTitle[titleKey(t, y)];
          // Title alone is not enough: the service must also stream it or have made it.
          if (known(s) && (streamsOn.has(s) || madeBy === s)) {
            service = s;
            break outer;
          }
        }
      }
    }
  }
  if (!service && madeBy && streamsOn.has(madeBy) && !forSale) {
    service = madeBy;
    why = "studio";
  }
  if (!service) return null;

  const own = flat.filter((p) => serviceOfProvider(p.provider_name) === service);
  const others = flat.filter((p) => serviceOfProvider(p.provider_name) !== service);
  const svc = ORIGINAL_SERVICES[service];
  return {
    service,
    name: svc.name,
    label: svc.label,
    logo: own.sort((a, b) => (a.display_priority ?? 999) - (b.display_priority ?? 999))[0]?.logo_path ?? logos.get(service) ?? null,
    exclusive: own.length > 0 && others.length === 0 && !forSale,
    why,
  };
}

async function tmdbGet<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  const key = process.env.TMDB_API_KEY;
  if (!key) throw new Error("TMDB_API_KEY not configured");
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  url.searchParams.set("api_key", key);
  url.searchParams.set("language", "en-US");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`TMDB ${res.status}`);
  return (await res.json()) as T;
}

// "2": read again once for the services added on 3 December 2026 (Hulu, MGM+, Starz).
const LOGOS_KEY = "originals:logos2";
const LOGOS_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Each service's US logo (for a film not streaming yet, whose answer names no logo), kept a month. */
async function serviceLogos(): Promise<Map<OriginalKey, string>> {
  const hit = getCachedEntry<[OriginalKey, string][]>(LOGOS_KEY);
  if (hit && Date.now() - hit.fetchedAt < LOGOS_TTL_MS) return new Map(hit.value);
  try {
    const out = new Map<OriginalKey, string>();
    for (const region of ["US"]) {
      const r = await tmdbGet<{ results?: RawProvider[] }>("/watch/providers/movie", { watch_region: region });
      const sorted = [...(r.results ?? [])].sort((a, b) => (a.display_priority ?? 999) - (b.display_priority ?? 999));
      for (const p of sorted) {
        const s = serviceOfProvider(p.provider_name);
        if (s && p.logo_path && !out.has(s)) out.set(s, p.logo_path);
      }
    }
    setCachedMany([[LOGOS_KEY, [...out]]]);
    return out;
  } catch {
    return new Map(hit?.value ?? []);
  }
}

/** A movie's answer is kept a week; made before the index existed, an hour (so the list gets its say soon). */
const ANSWER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const EARLY_ANSWER_TTL_MS = 60 * 60 * 1000;
/** `listAt`: when the Wikipedia index it was decided with was built (0: none yet). */
type StoredAnswer = { info: OriginalInfo | null; withList: boolean; listAt?: number };
const answerKey = (id: number) => `original:movie:${id}`;
const answerTtl = (a: StoredAnswer) => (a.withList ? ANSWER_TTL_MS : EARLY_ANSWER_TTL_MS);
/**
 * Whether a saved answer can still be used: within its time, and decided with the index there is now (a newer read of
 * the lists, with a service added or a film newly listed, has each movie worked out again).
 */
const answerFresh = (a: { value: StoredAnswer; fetchedAt: number }, now: number) =>
  now - a.fetchedAt <= answerTtl(a.value) && (!a.value.withList || (a.value.listAt ?? 0) >= (loadIndex()?.fetchedAt ?? 0));

/** Runs `fn` over `items`, `n` at a time. */
async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/**
 * For each movie, whether it is a service's original (null when not, or when TMDB could not be asked). Saved answers
 * are used while fresh; the rest are asked of TMDB, six at a time.
 */
export async function getOriginals(ids: number[], earlyMs = 0): Promise<Map<number, OriginalInfo | null>> {
  const out = new Map<number, OriginalInfo | null>();
  const now = Date.now();
  const saved = getCachedEntries<StoredAnswer>(ids.map(answerKey));
  const missing: number[] = [];
  for (const id of ids) {
    const s = saved.get(answerKey(id));
    if (s && answerFresh(s, now + earlyMs)) out.set(id, s.value.info);
    else missing.push(id);
  }
  if (!missing.length) return out;

  const stored = loadIndex();
  if (!stored || now - stored.fetchedAt > INDEX_TTL_MS) scheduleIndexBuild();
  const index = stored?.value.index ?? null;
  const logos = await serviceLogos();
  const fresh: [string, StoredAnswer][] = [];
  await pool(missing, 6, async (id) => {
    try {
      const m = await tmdbGet<TmdbMovie>(`/movie/${id}`, { append_to_response: "external_ids,watch/providers" });
      const info = decideOriginal(m, index, logos, calendarMatches().get(id) ?? null);
      fresh.push([answerKey(id), { info, withList: !!index, listAt: stored?.fetchedAt ?? 0 }]);
      out.set(id, info);
    } catch {
      // keep the old answer while TMDB can't be reached
      out.set(id, saved.get(answerKey(id))?.value.info ?? null);
    }
  });
  setCachedMany(fresh);
  return out;
}

/**
 * One movie's answer from details already fetched (the movie page's own TMDB call, which asks for the Wikidata item
 * and US services too), so the label comes with the page instead of a moment later. Saved like any other answer.
 */
export async function originalFromDetails(id: number, m: TmdbMovie): Promise<OriginalInfo | null> {
  const saved = getCachedEntry<StoredAnswer>(answerKey(id));
  if (saved && answerFresh(saved, Date.now())) return saved.value.info;
  const stored = loadIndex();
  if (!stored || Date.now() - stored.fetchedAt > INDEX_TTL_MS) scheduleIndexBuild();
  const index = stored?.value.index ?? null;
  const info = decideOriginal(m, index, await serviceLogos(), calendarMatches().get(id) ?? null);
  setCachedMany([[answerKey(id), { info, withList: !!index, listAt: stored?.fetchedAt ?? 0 } satisfies StoredAnswer]]);
  return info;
}

// ---------------------------------------------------------------------------------------------------------------
// The catalogue: every film on the lists, matched to TMDB, for the Originals page, Home's row and the Calendar.

/** One film on a service's list. */
export type CatalogFilm = {
  service: OriginalKey;
  /** TMDB's title when matched, else the list's. */
  title: string;
  tmdbId: number | null;
  poster: string | null;
  /** The list's date: the day, or (exact false) the month's last day. */
  date: string | null;
  exact: boolean;
  /** The list's words when it gives no day or month: "2027", "Late 2026", "TBA". */
  when: string | null;
  year: string | null;
  /** Listed under the films still to come. */
  listedUpcoming: boolean;
  /** TMDB's own release date, for sorting films the list gives no date. */
  tmdbDate: string | null;
  /** TMDB's average score out of 10 (with 10 votes or more), for the Rating sort. */
  rating: number | null;
  /** The Wikipedia article, linked for films TMDB does not have yet. */
  article: string | null;
};

/** One original on the Calendar. `exact` false: only the month is known, and `date` is its last day. */
export type CalendarOriginal = {
  tmdbId: number;
  title: string;
  poster: string | null;
  date: string;
  exact: boolean;
  service: OriginalKey;
};

const CATALOG_KEY = "originals:catalog";
const CALENDAR_KEY = "originals:calendar";
const MATCH_KEY = "originals:tmdbmatch";
/** A film not found on TMDB is looked for again after this; a found one is read again (poster, score) after a month. */
const MISS_RETRY_MS = 3 * 24 * 60 * 60 * 1000;
const MATCH_REFRESH_MS = 30 * 24 * 60 * 60 * 1000;

type Match = { id: number; title: string; poster: string | null; date: string | null; rating: number | null };
type SavedMatch = { m: Match | null; at: number };

// TMDB id -> service, for the dated films matched for the Calendar (kept in memory; dropped when saved again).
let calendarMemo: Map<number, OriginalKey> | null = null;
function calendarMatches(): Map<number, OriginalKey> {
  calendarMemo ??= new Map((getCachedEntry<CalendarOriginal[]>(CALENDAR_KEY)?.value ?? []).map((c) => [c.tmdbId, c.service]));
  return calendarMemo;
}

/**
 * The key a film's TMDB match is saved under: its Wikidata item and title, else its title and date (or year). The
 * title is in both, as a row's first link is sometimes a person or a topic rather than the film (a stand-up special
 * linking to the comedian), and two such rows would otherwise share one match.
 */
const matchKey = (f: WikiFilm) =>
  f.item ? `q:${f.item}|${normTitle(f.title, false)}` : `t:${normTitle(f.title, false)}|${f.date ?? f.year ?? ""}`;

/**
 * The TMDB movie for a list row: by its Wikidata item, else by the same title word for word ("Wolf" is not "The
 * Wolf"). With a date, TMDB's should be within about 4 months of it (or not set); failing that, a single film of that
 * title dated up to 18 months before (TMDB often gives a festival premiere, the service's date coming later). With
 * only a year, that year or one either side; with neither, only when a single film of that title is still to come (or
 * has no date).
 */
export async function tmdbMovieFor(f: WikiFilm): Promise<Match | null> {
  type Hit = {
    id: number;
    title?: string;
    original_title?: string;
    poster_path?: string | null;
    popularity?: number;
    release_date?: string;
    vote_average?: number;
    vote_count?: number;
  };
  const toMatch = (m: Hit): Match => ({
    id: m.id,
    title: m.title || f.title,
    poster: m.poster_path ?? null,
    date: m.release_date || null,
    rating: (m.vote_count ?? 0) >= 10 && m.vote_average ? m.vote_average : null,
  });
  if (f.item) {
    const r = await tmdbGet<{ movie_results?: Hit[] }>(`/find/${f.item}`, { external_source: "wikidata_id" });
    const m = r.movie_results?.[0];
    if (m) return toMatch(m);
  }
  const want = normTitle(f.title, false);
  const same = (m: Hit) => normTitle(m.title ?? "", false) === want || normTitle(m.original_title ?? "", false) === want;
  const best = (list: Hit[]) => list.sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0))[0];
  if (f.date) {
    const year = Number(f.date.slice(0, 4));
    const DAY = 24 * 60 * 60 * 1000;
    const near = (d: string | undefined) => !d || Math.abs(Date.parse(d) - Date.parse(f.date!)) <= 120 * DAY;
    const earlier = (d: string | undefined) => !!d && d < f.date! && Date.parse(f.date!) - Date.parse(d) <= 540 * DAY;
    const seen = new Map<number, Hit>();
    for (const y of [year, year - 1]) {
      const r = await tmdbGet<{ results?: Hit[] }>("/search/movie", { query: f.title, year: String(y) });
      const exact = (r.results ?? []).filter(same);
      const hit = best(exact.filter((m) => near(m.release_date || undefined)));
      if (hit) return toMatch(hit);
      for (const m of exact) seen.set(m.id, m);
    }
    const premiered = [...seen.values()].filter((m) => earlier(m.release_date || undefined));
    return premiered.length === 1 ? toMatch(premiered[0]) : null;
  }
  const r = await tmdbGet<{ results?: Hit[] }>("/search/movie", { query: f.title });
  const exact = (r.results ?? []).filter(same);
  if (f.year) {
    const y = Number(f.year);
    const hit = best(exact.filter((m) => !m.release_date || Math.abs(Number(m.release_date.slice(0, 4)) - y) <= 1));
    return hit ? toMatch(hit) : null;
  }
  const lastYear = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const coming = exact.filter((m) => !m.release_date || m.release_date >= lastYear);
  return coming.length === 1 ? toMatch(coming[0]) : null;
}

let catalogBuilding: Promise<void> | null = null;

/**
 * Matches every film on the lists to TMDB (only those not matched before, misses again after 3 days, matches again
 * after a month), then saves the catalogue and the Calendar's dated list. The first time takes a few minutes.
 */
function refreshCatalog(index: WikiIndex): Promise<void> {
  catalogBuilding ??= (async () => {
    try {
      const films = (index.films ?? []).filter((f) => known(f.service));
      const saved = getCachedEntry<Record<string, SavedMatch>>(MATCH_KEY)?.value ?? {};
      const now = Date.now();
      const due = [...new Set(films.map(matchKey))].filter((k) => {
        const s = saved[k];
        return !s || now - s.at > (s.m ? MATCH_REFRESH_MS : MISS_RETRY_MS);
      });
      const byKey = new Map(films.map((f) => [matchKey(f), f]));
      const started = Date.now();
      let failed = 0;
      await pool(due, 6, async (k) => {
        try {
          saved[k] = { m: await tmdbMovieFor(byKey.get(k)!), at: Date.now() };
        } catch {
          failed++; // TMDB could not be reached: keep what was there, ask again next time
        }
      });
      setCachedMany([[MATCH_KEY, saved]]);

      const catalog: CatalogFilm[] = films.map((f) => {
        const m = saved[matchKey(f)]?.m ?? null;
        return {
          service: f.service,
          title: m?.title ?? f.title,
          tmdbId: m?.id ?? null,
          poster: m?.poster ?? null,
          date: f.date,
          exact: f.exact,
          when: f.when,
          year: f.year,
          listedUpcoming: f.listedUpcoming,
          tmdbDate: m?.date ?? null,
          rating: m?.rating ?? null,
          article: f.article,
        };
      });

      // The Calendar: dated films from about a month back, once per movie (the exact date wins, then the earliest).
      const since = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const byId = new Map<number, CalendarOriginal>();
      for (const c of catalog) {
        if (!c.tmdbId || !c.date || c.date < since) continue;
        const entry: CalendarOriginal = { tmdbId: c.tmdbId, title: c.title, poster: c.poster, date: c.date, exact: c.exact, service: c.service };
        const had = byId.get(c.tmdbId);
        if (!had || (entry.exact && !had.exact) || (entry.exact === had.exact && entry.date < had.date)) byId.set(c.tmdbId, entry);
      }
      const calendar = [...byId.values()].sort((a, b) => a.date.localeCompare(b.date));
      setCachedMany([
        [CATALOG_KEY, catalog],
        [CALENDAR_KEY, calendar],
      ]);
      catalogMemo = null;
      calendarMemo = null;
      // Their saved "is it an original" answers are worked out again (one may have said no before the match).
      deleteCached(calendar.map((c) => answerKey(c.tmdbId)));
      const matched = catalog.filter((c) => c.tmdbId).length;
      logInfo(
        `[originals] catalogue: ${matched} of ${catalog.length} films on TMDB (${due.length} looked up in ` +
          `${Math.round((Date.now() - started) / 1000)}s${failed ? `, ${failed} could not be asked` : ""}); ` +
          `calendar ${calendar.length}`,
      );
    } catch (e) {
      logError("[originals] building the catalogue failed", e);
    } finally {
      catalogBuilding = null;
    }
  })();
  return catalogBuilding;
}

// The catalogue in memory once read (a few hundred KB); dropped when a new one is saved.
let catalogMemo: CatalogFilm[] | null = null;

/** The saved catalogue, or null before the first one (a build is then started in the background). */
function loadCatalog(): CatalogFilm[] | null {
  catalogMemo ??= getCachedEntry<CatalogFilm[]>(CATALOG_KEY)?.value ?? null;
  if (!catalogMemo) {
    const stored = loadIndex();
    if (stored?.value.index.films) void refreshCatalog(stored.value.index);
  }
  return catalogMemo;
}

/**
 * Still to come? By the list's date when it has one; else by TMDB's date when TMDB says it is out; else as the list
 * files it (an "Upcoming" section, or a year still ahead).
 */
function isUpcoming(f: CatalogFilm, today: string): boolean {
  if (f.date) return f.date > today;
  if (f.tmdbDate && f.tmdbDate <= today) return false;
  return f.listedUpcoming || (!!f.year && f.year > today.slice(0, 4));
}

export type OriginalsPage = {
  /** False until the first catalogue is ready (it takes a few minutes the first time). */
  ready: boolean;
  services: { key: OriginalKey; name: string; logo: string | null; upcoming: number; released: number }[];
  films: (CatalogFilm & { upcoming: boolean })[];
};

/** One service's whole list for the Originals page, and every service's counts for its picker. */
export async function originalsPage(service: OriginalKey): Promise<OriginalsPage> {
  const catalog = loadCatalog();
  const logos = await serviceLogos();
  const today = new Date().toISOString().slice(0, 10);
  const counts = new Map<OriginalKey, { upcoming: number; released: number }>();
  const films: OriginalsPage["films"] = [];
  for (const f of catalog ?? []) {
    if (!known(f.service)) continue;
    const upcoming = isUpcoming(f, today);
    const c = counts.get(f.service) ?? { upcoming: 0, released: 0 };
    if (upcoming) c.upcoming++;
    else c.released++;
    counts.set(f.service, c);
    if (f.service === service) films.push({ ...f, upcoming });
  }
  return {
    ready: !!catalog,
    services: ORIGINAL_KEYS.filter((k) => known(k)).map((k) => ({
      key: k,
      name: ORIGINAL_SERVICES[k].name,
      logo: logos.get(k) ?? null,
      upcoming: counts.get(k)?.upcoming ?? 0,
      released: counts.get(k)?.released ?? 0,
    })),
    films,
  };
}

/** Home's row: the next originals with a date, across all services, soonest first (each movie once). */
export async function upcomingOriginals(limit = 20): Promise<(CatalogFilm & { name: string })[]> {
  const today = new Date().toISOString().slice(0, 10);
  const seen = new Set<number>();
  const out: (CatalogFilm & { name: string })[] = [];
  const list = (loadCatalog() ?? [])
    .filter((f) => known(f.service) && f.tmdbId && f.date && f.date > today)
    .sort((a, b) => a.date!.localeCompare(b.date!));
  for (const f of list) {
    if (seen.has(f.tmdbId!)) continue;
    seen.add(f.tmdbId!);
    out.push({ ...f, name: ORIGINAL_SERVICES[f.service].name });
    if (out.length >= limit) break;
  }
  return out;
}

/** The originals dated in one month ("2026-12"), with each service's name and logo. */
export async function calendarOriginals(month: string): Promise<(CalendarOriginal & { name: string; label: string; logo: string | null })[]> {
  const list = getCachedEntry<CalendarOriginal[]>(CALENDAR_KEY)?.value;
  if (!list) loadCatalog(); // starts the first build if there is none yet
  const inMonth = (list ?? []).filter((c) => c.date.startsWith(`${month}-`) && known(c.service));
  if (!inMonth.length) return [];
  const logos = await serviceLogos();
  return inMonth.map((c) => ({
    ...c,
    name: ORIGINAL_SERVICES[c.service].name,
    label: ORIGINAL_SERVICES[c.service].label,
    logo: logos.get(c.service) ?? null,
  }));
}

// ---------------------------------------------------------------------------------------------------------------
// Background: the index build, then every library and list movie's answer, so the Originals filter has them.

const TICK_MS = 6 * 60 * 60 * 1000;
const FIRST_TICK_MS = 4 * 60 * 1000;

let ticking = false;

async function tick(): Promise<void> {
  if (!process.env.TMDB_API_KEY || ticking) return;
  ticking = true;
  try {
    const stored = loadIndex();
    const age = stored ? Date.now() - stored.fetchedAt : Infinity;
    const failedBefore = (stored?.value.failed.length ?? 0) > 0;
    // An index from before the Calendar dates were read ("upcoming" missing), or without a service added since, is
    // read again at once.
    // An index from before every film was kept ("films" missing), or without a service added since, is read again
    // at once.
    const outdated =
      !!stored && (!stored.value.index.films || ORIGINAL_KEYS.some((k) => !(k in stored.value.index.counts)));
    if (age > INDEX_TTL_MS || outdated || (failedBefore && age > INDEX_RETRY_MS)) await rebuildWikiIndex();
    else if (stored && !getCachedEntry(CATALOG_KEY)) await refreshCatalog(stored.value.index);
    const { getDb } = await import("./db.ts");
    const ids = (
      getDb()
        .prepare(`SELECT tmdb_id FROM library_items WHERE media_type = 'movie' UNION SELECT tmdb_id FROM list_items WHERE media_type = 'movie'`)
        .all() as { tmdb_id: number }[]
    ).map((r) => r.tmdb_id);
    // Asks a little early, so an answer is not out of date between two ticks.
    const before = Date.now();
    const res = await getOriginals(ids, TICK_MS);
    const found = [...res.values()].filter(Boolean).length;
    logInfo(`[originals] ${ids.length} movies checked in ${Math.round((Date.now() - before) / 1000)}s, ${found} originals`);
  } finally {
    ticking = false;
  }
}

/** Starts a build in the background (a movie was asked about with no index, or an old one), unless one ran lately. */
function scheduleIndexBuild(): void {
  if (building || Date.now() - lastBuildAt < INDEX_RETRY_MS) return;
  void rebuildWikiIndex();
}

const g = globalThis as { __popcornhourOriginalsTimer?: boolean };

/** Starts the six-hourly check once per server process (called when the database is first opened). */
export function startOriginalsScheduler(): void {
  if (g.__popcornhourOriginalsTimer) return;
  g.__popcornhourOriginalsTimer = true;
  const run = () => {
    tick().catch((e) => logError("[originals] background check failed", e));
  };
  setTimeout(run, FIRST_TICK_MS).unref();
  setInterval(run, TICK_MS).unref();
}
