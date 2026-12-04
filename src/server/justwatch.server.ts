import { getCachedEntry, setCachedMany } from "./tmdb-cache.server.ts";

/**
 * A movie's or show's own page on JustWatch, for the JustWatch button under "Where to watch" (and in Links).
 *
 * JustWatch has no address by IMDb or TMDB id, so its site's own search (the GraphQL API its pages use) is asked for
 * the title in the streaming country, and the result whose TMDB id (or IMDb id) matches is taken: the right title
 * even when several share a name. The answer is the page's path with its country, e.g. "/au/movie/inception".
 */

const TTL_MS = 30 * 24 * 60 * 60 * 1000; // a title's JustWatch page rarely moves
const MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000; // new titles get added
const HEADERS = { "User-Agent": "Popcornhour/1.0 (self-hosted movie tracker)", "Content-Type": "application/json" };

const QUERY = `query($country: Country!, $q: String!) {
  popularTitles(country: $country, first: 10, filter: { searchQuery: $q }) {
    edges { node { objectType content(country: $country, language: "en") { fullPath externalIds { imdbId tmdbId } } } }
  }
}`;

type Edge = {
  node?: { objectType?: string; content?: { fullPath?: string; externalIds?: { imdbId?: string | null; tmdbId?: string | null } } };
};

async function search(country: string, q: string): Promise<Edge[]> {
  const res = await fetch("https://apis.justwatch.com/graphql", {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ query: QUERY, variables: { country, q } }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from JustWatch`);
  const r = (await res.json()) as { data?: { popularTitles?: { edges?: Edge[] } }; errors?: unknown[] };
  // A country JustWatch doesn't cover answers with an error, not a network failure: treated as "no page".
  return r.data?.popularTitles?.edges ?? [];
}

/**
 * The page's path, or null when JustWatch has no page for it in that country. Kept a month (a miss a week). When
 * JustWatch can't be reached, the last answer is kept; with none, undefined, and nothing is stored.
 */
export async function getJustWatchPath(
  mediaType: "movie" | "tv",
  tmdbId: number,
  imdbId: string | null,
  titles: string[],
  country: string,
): Promise<string | null | undefined> {
  const key = `jw:${country}:${mediaType}:${tmdbId}`;
  const hit = getCachedEntry<string | null>(key);
  if (hit && Date.now() - hit.fetchedAt < (hit.value ? TTL_MS : MISS_TTL_MS)) return hit.value;
  const type = mediaType === "tv" ? "SHOW" : "MOVIE";
  let path: string | null = null;
  try {
    // The title first, then the original title (a foreign film can be listed under either).
    for (const q of [...new Set(titles.filter(Boolean))]) {
      const edges = (await search(country, q)).filter((e) => e.node?.objectType === type);
      const match =
        edges.find((e) => e.node?.content?.externalIds?.tmdbId === String(tmdbId)) ??
        (imdbId ? edges.find((e) => e.node?.content?.externalIds?.imdbId === imdbId) : undefined);
      const p = match?.node?.content?.fullPath;
      if (p && /^\/[a-z]{2}\//.test(p)) {
        path = p;
        break;
      }
    }
  } catch {
    return hit ? hit.value : undefined;
  }
  setCachedMany([[key, path]]);
  return path;
}

// ---- what a new film can be watched on right now, straight from JustWatch

/**
 * TMDB's "where to watch" lists are copied from JustWatch and lag it by a few hours to about a day, so on a film's
 * release day TMDB often lists nothing although JustWatch already has the service (The Man with the Bag on Prime
 * Video, 2 Dec 2026: on JustWatch from 08:00 UTC, still missing on TMDB at 10:00). For a film released in the last
 * week (callers check that, see isNewRelease), when TMDB lists nothing, JustWatch's own offers are asked for and
 * turned into the same shape TMDB uses, with TMDB's ids and logos where the service name matches one of TMDB's.
 */

export type JwProvider = { provider_id: number; provider_name: string; logo_path: string | null; display_priority?: number };
export type JwRegion = { flatrate?: JwProvider[]; rent?: JwProvider[]; buy?: JwProvider[]; free?: JwProvider[]; ads?: JwProvider[] };

const DAY_MS = 24 * 60 * 60 * 1000;
/** A date from a week back to a day ahead: the days TMDB may still be catching up with JustWatch. */
export function isNewRelease(date: string | null | undefined, now = Date.now()): boolean {
  if (!date) return false;
  const d = Date.parse(date);
  return !Number.isNaN(d) && d >= now - 7 * DAY_MS && d <= now + DAY_MS;
}

const OFFERS_TTL_MS = 60 * 60 * 1000; // asked again hourly, like the availability of a film whose date is near
const TMDB_PROVIDERS_TTL_MS = 7 * DAY_MS;

const OFFERS_QUERY = `query($country: Country!, $q: String!) {
  popularTitles(country: $country, first: 10, filter: { searchQuery: $q }) {
    edges { node { objectType content(country: $country, language: "en") { externalIds { imdbId tmdbId } }
      offers(country: $country, platform: WEB) { monetizationType availableFromTime package { clearName } } } }
  }
}`;

type OfferEdge = {
  node?: {
    objectType?: string;
    content?: { externalIds?: { imdbId?: string | null; tmdbId?: string | null } };
    offers?: { monetizationType?: string; availableFromTime?: string | null; package?: { clearName?: string } }[];
  };
};

const norm = (s: string) => s.toLowerCase().replace(/\+/g, "plus").replace(/[^a-z0-9]/g, "");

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

/** TMDB's list of services in a country (ids and logos), kept a week. */
async function tmdbProviders(country: string): Promise<Map<string, JwProvider>> {
  const key = `tmdbproviders:${country}`;
  const hit = getCachedEntry<JwProvider[]>(key);
  let list = hit && Date.now() - hit.fetchedAt < TMDB_PROVIDERS_TTL_MS ? hit.value : null;
  if (!list) {
    try {
      const r = await tmdbGet<{ results?: (JwProvider & { display_priorities?: Record<string, number> })[] }>(
        "/watch/providers/movie",
        { watch_region: country },
      );
      list = (r.results ?? []).map((p) => ({
        provider_id: p.provider_id,
        provider_name: p.provider_name,
        logo_path: p.logo_path,
        display_priority: p.display_priorities?.[country] ?? p.display_priority,
      }));
      setCachedMany([[key, list]]);
    } catch {
      list = hit?.value ?? [];
    }
  }
  return new Map(list.map((p) => [norm(p.provider_name), p]));
}

/**
 * A service's TMDB logo by the name another site uses for it ("Prime Video", "MGM+", "Apple TV+"), in a country's
 * list: the same name, or one that contains the other ("Prime Video" in "Amazon Prime Video"), most prominent first.
 * Null when none fits. For the Calendar's posters, whose services come from whentostream by name.
 */
export async function serviceLogoByName(names: string[], country = "US"): Promise<Map<string, string | null>> {
  const list = await tmdbProviders(country);
  const ranked = [...list.entries()].sort(
    (a, b) => (a[1].display_priority ?? 999) - (b[1].display_priority ?? 999),
  );
  const out = new Map<string, string | null>();
  for (const name of new Set(names)) {
    const want = norm(name);
    const bare = want.replace(/plus$/, ""); // "appletvplus" -> "appletv" (TMDB renamed it Apple TV)
    if (!want) continue;
    const hit =
      list.get(want) ??
      list.get(bare) ??
      ranked.find(([k]) => k.includes(want) || (bare.length >= 4 && k.includes(bare)))?.[1] ??
      null;
    out.set(name, hit?.logo_path ?? null);
  }
  return out;
}

const KIND: Record<string, keyof JwRegion> = {
  FLATRATE: "flatrate",
  FLATRATE_AND_BUY: "flatrate",
  RENT: "rent",
  BUY: "buy",
  FREE: "free",
  ADS: "ads",
};

/**
 * What JustWatch says a movie can be watched on today in a country, in TMDB's shape; null when it has nothing (or
 * no page for it). Kept an hour. When JustWatch can't be reached, the last answer is kept; with none, null.
 */
export async function getJustWatchOffers(tmdbId: number, country: string): Promise<JwRegion | null> {
  const key = `jwoffers:${country}:movie:${tmdbId}`;
  const hit = getCachedEntry<JwRegion | null>(key);
  if (hit && Date.now() - hit.fetchedAt < OFFERS_TTL_MS) return hit.value;
  try {
    const m = await tmdbGet<{ title?: string; original_title?: string; external_ids?: { imdb_id?: string | null } }>(
      `/movie/${tmdbId}`,
      { append_to_response: "external_ids" },
    );
    const imdbId = m.external_ids?.imdb_id ?? null;
    let offers: NonNullable<OfferEdge["node"]>["offers"] | undefined;
    for (const q of [...new Set([m.title, m.original_title].filter((t): t is string => !!t))]) {
      const res = await fetch("https://apis.justwatch.com/graphql", {
        method: "POST",
        headers: HEADERS,
        body: JSON.stringify({ query: OFFERS_QUERY, variables: { country, q } }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} from JustWatch`);
      const r = (await res.json()) as { data?: { popularTitles?: { edges?: OfferEdge[] } } };
      const edges = (r.data?.popularTitles?.edges ?? []).filter((e) => e.node?.objectType === "MOVIE");
      const match =
        edges.find((e) => e.node?.content?.externalIds?.tmdbId === String(tmdbId)) ??
        (imdbId ? edges.find((e) => e.node?.content?.externalIds?.imdbId === imdbId) : undefined);
      if (match) {
        offers = match.node?.offers ?? [];
        break;
      }
    }
    const known = offers?.length ? await tmdbProviders(country) : new Map<string, JwProvider>();
    const out: JwRegion = {};
    const seen = new Set<string>();
    const now = Date.now();
    for (const o of offers ?? []) {
      const kind = KIND[o.monetizationType ?? ""];
      const name = o.package?.clearName;
      if (!kind || !name) continue;
      if (o.availableFromTime && Date.parse(o.availableFromTime) > now) continue; // a pre-order or a future date
      const p = known.get(norm(name)) ?? { provider_id: -Math.abs(hashName(name)), provider_name: name, logo_path: null };
      if (seen.has(`${kind}:${p.provider_id}`)) continue;
      seen.add(`${kind}:${p.provider_id}`);
      (out[kind] ??= []).push(p);
    }
    for (const list of Object.values(out)) list!.sort((a, b) => (a.display_priority ?? 999) - (b.display_priority ?? 999));
    const value = Object.keys(out).length ? out : null;
    setCachedMany([[key, value]]);
    return value;
  } catch {
    return hit ? hit.value : null;
  }
}

function hashName(s: string): number {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0;
  return h || 1;
}

/** True when JustWatch lists a way to watch today other than buying (the same rule as TMDB's lists). */
export function canWatchNow(r: JwRegion | null): boolean {
  return !!(r?.flatrate?.length || r?.rent?.length || r?.free?.length || r?.ads?.length);
}
