import { useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { getOriginals } from "@/lib/tmdb.functions";

/** A streaming service's own film ("Netflix Original"): see src/server/originals.server.ts. */
export type Original = NonNullable<Awaited<ReturnType<typeof getOriginals>>[number]["original"]>;

/** How a region's provider name is told apart as the original's service (to not show its logo twice). */
const PROVIDER_OF: Record<Original["service"], RegExp> = {
  netflix: /netflix/,
  apple: /appletv/,
  prime: /primevideo/,
  disney: /disneyplus/,
  hbo: /^(hbo)?max/,
  paramount: /paramountplus/,
  peacock: /peacock/,
  hulu: /hulu/,
  mgm: /mgmplus/,
  starz: /starz/,
};

/** Is this streaming service (a provider name, "Netflix Standard with Ads") the one the original belongs to? */
export function isOriginalsService(original: Original, providerName: string): boolean {
  return PROVIDER_OF[original.service].test(providerName.toLowerCase().replace(/\+/g, "plus").replace(/[^a-z0-9]/g, ""));
}

const STALE_MS = 1000 * 60 * 60 * 6;
const keyOf = (id: number) => ["original", id] as const;

// Posters ask one at a time as they scroll into view; asks within a few milliseconds of each other go to the server
// as one call (as the streaming logos do).
const BATCH_MS = 40;
const BATCH_MAX = 100;
let queue: { id: number; resolve: (o: Original | null) => void }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

async function flush() {
  timer = null;
  const batch = queue;
  queue = [];
  for (let i = 0; i < batch.length; i += BATCH_MAX) {
    const chunk = batch.slice(i, i + BATCH_MAX);
    try {
      const res = await getOriginals({ data: { ids: [...new Set(chunk.map((r) => r.id))] } });
      const byId = new Map(res.map((r) => [r.tmdbId, r.original]));
      for (const r of chunk) r.resolve(byId.get(r.id) ?? null);
    } catch {
      for (const r of chunk) r.resolve(null); // a label is decoration: never break a poster
    }
  }
}

function requestOriginal(id: number): Promise<Original | null> {
  return new Promise((resolve) => {
    queue.push({ id, resolve });
    if (!timer) timer = setTimeout(flush, BATCH_MS);
  });
}

/** One movie's lookup, for prefetching (the movie page's loader asks alongside the details). */
export const originalQuery = (id: number) => ({
  queryKey: keyOf(id),
  queryFn: () => requestOriginal(id),
  staleTime: STALE_MS,
});

/** Whether one movie is a service's original. Shows have none (null). Fetches only once `enabled`. */
export function useOriginal(mediaType: string | undefined, tmdbId: number | string, enabled = true) {
  const id = Number(tmdbId);
  return useQuery({
    ...originalQuery(id),
    enabled: enabled && mediaType === "movie" && Number.isFinite(id) && id > 0,
  });
}

type Row = Awaited<ReturnType<typeof getOriginals>>[number];

/** Joins the chunks' answers; a fixed function, so React Query hands back the same object until an answer changes. */
function joinChunks(results: { data?: Row[]; isPending: boolean }[]) {
  return { data: results.flatMap((r) => r.data ?? []), loading: results.some((r) => r.isPending) };
}

async function fetchChunk(qc: QueryClient, ids: number[]): Promise<Row[]> {
  const res = await getOriginals({ data: { ids } });
  // Each poster's own lookup then finds its answer already there.
  for (const r of res) qc.setQueryData(keyOf(r.tmdbId), r.original);
  return res;
}

/**
 * Whether each of many movies is an original, for the Originals filter. Asked only while `enabled` (the filter is
 * in use or its panel is open). `get` gives undefined while a movie's answer is still coming.
 */
export function useOriginalsMap(movieIds: readonly number[], enabled: boolean) {
  const qc = useQueryClient();
  const chunks = useMemo(() => {
    const ids = [...new Set(movieIds)].sort((a, b) => a - b);
    const out: number[][] = [];
    for (let i = 0; i < ids.length; i += 500) out.push(ids.slice(i, i + 500));
    return out;
  }, [movieIds]);
  const { data, loading } = useQueries({
    queries: chunks.map((ids) => ({
      queryKey: ["originals", ids.join(",")],
      queryFn: () => fetchChunk(qc, ids),
      enabled,
      staleTime: STALE_MS,
    })),
    combine: joinChunks,
  });
  return useMemo(() => {
    const map = new Map(data.map((r) => [r.tmdbId, r.original]));
    return {
      get: (tmdbId: number): Original | null | undefined => map.get(tmdbId),
      loading: enabled && loading,
    };
  }, [data, loading, enabled]);
}
