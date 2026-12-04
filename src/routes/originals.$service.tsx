import { createFileRoute, Link } from "@tanstack/react-router";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, ArrowUpDown, CalendarDays, ExternalLink, Loader2, Star, Type } from "lucide-react";
import { getOriginalsPage } from "@/lib/tmdb.functions";
import { img, type MediaItem } from "@/lib/tmdb";
import { PosterCard } from "@/components/media/PosterCard";
import { LoadMore } from "@/components/media/LoadMore";
import { BackButton } from "@/components/layout/AppShell";
import { ReleaseDateBadge, shortDate } from "@/components/media/ReleaseDateBadge";
import { useRtScores } from "@/hooks/use-rt-scores";
import { useLibraryStatus } from "@/hooks/use-library-status";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * Originals: one streaming service's own films, from Wikipedia's lists (src/server/originals.server.ts).
 *   Upcoming  by month for the dated ones (a month alone shows as just the month), then the ones with no date yet
 *             (with the list's words: "2027", "Late 2026", "TBA"), then those TMDB does not have yet, as text.
 *   Released  newest first, with a Sort menu and "Hide watched", as in the Library; then those TMDB lacks, as text.
 * Opened from a movie page's "Netflix Original" chip, Home's Streaming originals row and the Search page.
 */

type Tab = "upcoming" | "released";
type SortKey = "release" | "rt" | "name";
type Prefs = { sort: SortKey; dir: "asc" | "desc"; hideWatched: boolean };

const PAGE_SIZE = 30;
const PREFS_KEY = "cx:originals-prefs";
const DEFAULT_PREFS: Prefs = { sort: "release", dir: "desc", hideWatched: false };
const SORTS: { value: SortKey; label: string; icon: typeof Star }[] = [
  { value: "release", label: "Release date", icon: CalendarDays },
  { value: "rt", label: "Rotten Tomatoes", icon: Star },
  { value: "name", label: "Title", icon: Type },
];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const originalsQuery = (service: string) =>
  queryOptions({
    queryKey: ["originals-page", service],
    queryFn: () => getOriginalsPage({ data: { service } }),
    staleTime: 1000 * 60 * 30,
  });

export const Route = createFileRoute("/originals/$service")({
  validateSearch: (s: Record<string, unknown>): { tab?: Tab } => ({
    tab: s.tab === "released" ? "released" : undefined,
  }),
  // Returns the list, so a page drawn on the server hands it to the browser with the page (as the Browse pages do).
  loader: ({ context, params }) => context.queryClient.ensureQueryData(originalsQuery(params.service)),
  head: () => ({ meta: [{ title: "Originals — Popcornhour" }] }),
  component: OriginalsPage,
});

type Data = Awaited<ReturnType<typeof getOriginalsPage>>;
type Film = Data["films"][number];

/** How many posters each view (service, tab, sort) had drawn, so coming Back draws as many and keeps your place. */
const shownByView = new Map<string, number>();

function readPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null");
    if (p && typeof p === "object") {
      return {
        sort: SORTS.some((s) => s.value === p.sort) ? p.sort : DEFAULT_PREFS.sort,
        dir: p.dir === "asc" ? "asc" : "desc",
        hideWatched: p.hideWatched === true,
      };
    }
  } catch {
    /* nothing saved, or no storage */
  }
  return DEFAULT_PREFS;
}

/** A film as a poster card's item. */
const asItem = (f: Film): MediaItem =>
  ({
    id: f.tmdbId!,
    media_type: "movie",
    title: f.title,
    poster_path: f.poster,
    release_date: f.date ?? f.tmdbDate ?? (f.year ? `${f.year}-01-01` : undefined),
    vote_average: f.rating ?? undefined,
  }) as MediaItem;

/** The date a released film sorts by: the list's, else TMDB's, else its year. */
const releasedOn = (f: Film) => f.date ?? f.tmdbDate ?? (f.year ? `${f.year}-12-31` : null);

/** "Dec" for a month this year, "Jan 2027" for another year (a film whose day is not known yet). */
function monthLabel(date: string): string {
  const name = MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3);
  return date.slice(0, 4) === String(new Date().getFullYear()) ? name : `${name} ${date.slice(0, 4)}`;
}

function OriginalsPage() {
  const { service } = Route.useParams();
  const { tab = "upcoming" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const loaded = Route.useLoaderData();
  const { data, isFetching, refetch } = useQuery({ ...originalsQuery(service), ...(loaded ? { initialData: loaded } : {}) });

  const [prefs, setPrefsState] = useState<Prefs>(DEFAULT_PREFS);
  useEffect(() => setPrefsState(readPrefs()), []); // after the first draw, so the server's page and the browser's agree
  const setPrefs = (patch: Partial<Prefs>) =>
    setPrefsState((p) => {
      const next = { ...p, ...patch };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        /* not saved; still applies now */
      }
      return next;
    });

  const current = data?.services.find((s) => s.key === data.service);
  const films = data?.films ?? [];

  // Upcoming: the dated ones by month, then those with no date, then those TMDB lacks.
  const upcoming = useMemo(() => {
    const list = films.filter((f) => f.upcoming);
    const dated = list.filter((f) => f.tmdbId && f.date).sort((a, b) => a.date!.localeCompare(b.date!) || a.title.localeCompare(b.title));
    const months: { key: string; label: string; films: Film[] }[] = [];
    for (const f of dated) {
      const key = f.date!.slice(0, 7);
      let m = months[months.length - 1];
      if (!m || m.key !== key) {
        m = { key, label: `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`, films: [] };
        months.push(m);
      }
      m.films.push(f);
    }
    const undated = list
      .filter((f) => f.tmdbId && !f.date)
      .sort((a, b) => (a.year ?? "9999").localeCompare(b.year ?? "9999") || a.title.localeCompare(b.title));
    const missing = list.filter((f) => !f.tmdbId).sort((a, b) => (a.date ?? a.year ?? "9999").localeCompare(b.date ?? b.year ?? "9999"));
    return { months, undated, missing };
  }, [films]);

  // Rotten Tomatoes scores for the released films, asked for only while that sort is chosen (the Library's lookup: a
  // saved score is used, and new ones count against the server's daily allowance, so a big list fills in over a day
  // or two; films without a score yet go last).
  const rtItems = useMemo(
    () => films.filter((f) => !f.upcoming && f.tmdbId).map((f) => ({ mediaType: "movie" as const, tmdbId: f.tmdbId! })),
    [films],
  );
  const getRt = useRtScores(rtItems, prefs.sort === "rt");

  // Released: sorted as chosen; the films TMDB lacks go in a text list after them.
  const released = useMemo(() => {
    const list = films.filter((f) => !f.upcoming);
    const dir = prefs.dir === "asc" ? 1 : -1;
    // Films without the value sorted by go last, whichever way round.
    const last = <T,>(a: T | null, b: T | null, cmp: (x: T, y: T) => number) =>
      a === null || b === null ? (a === null ? (b === null ? 0 : 1) : -1) : dir * cmp(a, b);
    const posters = list
      .filter((f) => f.tmdbId)
      .sort((a, b) =>
        prefs.sort === "name"
          ? dir * a.title.localeCompare(b.title)
          : prefs.sort === "rt"
            ? last(getRt("movie", a.tmdbId!), getRt("movie", b.tmdbId!), (x, y) => x - y)
            : last(releasedOn(a), releasedOn(b), (x, y) => x.localeCompare(y)),
      );
    const missing = list.filter((f) => !f.tmdbId).sort((a, b) => (releasedOn(b) ?? "").localeCompare(releasedOn(a) ?? ""));
    return { posters, missing };
  }, [films, prefs.sort, prefs.dir, getRt]);

  // "Hide watched" (Released only).
  const status = useLibraryStatus();
  const shownReleased = prefs.hideWatched ? released.posters.filter((f) => !status("movie", f.tmdbId!).watched) : released.posters;

  // Released draws 30 posters at a time as you scroll (the Library's way); the count is kept for Back.
  const viewKey = `${service}|${prefs.sort}|${prefs.dir}|${prefs.hideWatched}`;
  const [shown, setShown] = useState(() => shownByView.get(viewKey) ?? PAGE_SIZE);
  useEffect(() => setShown(shownByView.get(viewKey) ?? PAGE_SIZE), [viewKey]);
  useEffect(() => {
    shownByView.set(viewKey, shown);
  }, [viewKey, shown]);
  const more = useCallback(() => setShown((n) => n + PAGE_SIZE), []);

  const goTab = (next: Tab) =>
    navigate({ search: { tab: next === "upcoming" ? undefined : next }, replace: true, resetScroll: false, viewTransition: false });

  return (
    <div className="px-4 md:px-10 py-4 md:py-10 space-y-5">
      <div className="flex items-center gap-3">
        <BackButton className="grid size-10 shrink-0 place-items-center rounded-full border border-border bg-surface hover:bg-surface-elevated">
          <ArrowLeft className="size-5" />
        </BackButton>
        <div className="min-w-0">
          <h1 className="text-2xl md:text-4xl font-bold tracking-tight truncate">{current ? `${current.name} originals` : "Originals"}</h1>
          <p className="text-sm text-muted-foreground">From Wikipedia's lists of each service's own films</p>
        </div>
      </div>

      {/* The services, with how many each has. */}
      <div className="-mx-4 flex gap-2 overflow-x-auto scrollbar-none px-4 md:mx-0 md:flex-wrap md:px-0">
        {data?.services.map((s) => {
          const on = s.key === data.service;
          return (
            <Link
              key={s.key}
              to="/originals/$service"
              params={{ service: s.key }}
              search={{ tab: tab === "released" ? "released" : undefined }}
              replace
              viewTransition={false}
              className={[
                "inline-flex shrink-0 items-center gap-2 rounded-full py-1 pl-1 pr-3.5 text-sm font-medium transition active:scale-95",
                on ? "bg-primary text-primary-foreground" : "bg-white/[0.07] hover:bg-white/[0.13]",
              ].join(" ")}
            >
              {/* no-glass: a solid logo, so the liquid-glass blur (styles.css) would only cost drawing time. */}
              <span className="no-glass size-7 shrink-0 overflow-hidden rounded-full border border-white bg-surface">
                {s.logo && <img src={img(s.logo, "w92")!} alt="" className="size-full object-cover" />}
              </span>
              {s.name}
            </Link>
          );
        })}
      </div>

      {data && !data.ready ? (
        <div className="space-y-3 py-8">
          <p className="font-medium">Getting the lists ready…</p>
          <p className="text-sm text-muted-foreground">
            The first time, every film on the lists is looked up on TMDB, which takes a few minutes.
          </p>
          <button
            type="button"
            onClick={() => refetch()}
            className="inline-flex items-center gap-2 rounded-full border border-border bg-surface px-4 py-2 text-sm font-medium hover:bg-surface-elevated"
          >
            {isFetching && <Loader2 className="size-4 animate-spin" />}
            Check again
          </button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="grid grid-cols-2 gap-1 rounded-full bg-white/[0.07] p-1" role="tablist">
              {(["upcoming", "released"] as const).map((t) => {
                const on = tab === t;
                const n = t === "upcoming" ? current?.upcoming : current?.released;
                return (
                  <button
                    key={t}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => !on && goTab(t)}
                    className={[
                      "rounded-full px-4 py-1.5 text-sm font-medium transition",
                      on ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                    ].join(" ")}
                  >
                    {t === "upcoming" ? "Upcoming" : "Released"}
                    {n !== undefined && <span className="ml-1.5 tabular-nums opacity-80">{n.toLocaleString("en-AU")}</span>}
                  </button>
                );
              })}
            </div>
            {tab === "released" && (
              <div className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  aria-pressed={prefs.hideWatched}
                  onClick={() => setPrefs({ hideWatched: !prefs.hideWatched })}
                  className={[
                    "rounded-full border px-3 py-1.5 text-xs",
                    prefs.hideWatched ? "border-primary bg-primary/15 text-primary" : "border-border bg-surface hover:border-primary/50",
                  ].join(" ")}
                >
                  Hide watched
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button className="inline-flex items-center gap-2 rounded-full bg-surface border border-border px-3 py-1.5 text-xs hover:border-primary/50">
                      <ArrowUpDown className="size-3.5" />
                      {SORTS.find((s) => s.value === prefs.sort)!.label}
                      {prefs.dir === "asc" ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />}
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    {SORTS.map((s) => (
                      <DropdownMenuItem
                        key={s.value}
                        // A new sort starts the way it reads best: newest / highest first, titles A to Z.
                        onClick={() => setPrefs({ sort: s.value, dir: s.value === "name" ? "asc" : "desc" })}
                        className={prefs.sort === s.value ? "bg-primary/15 text-primary" : ""}
                      >
                        <s.icon className="size-4" />
                        {s.label}
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => setPrefs({ dir: prefs.dir === "asc" ? "desc" : "asc" })}>
                      {prefs.dir === "asc" ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}
                      {prefs.dir === "asc" ? "Ascending" : "Descending"}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </div>

          {tab === "upcoming" ? (
            <div className="space-y-8">
              {upcoming.months.map((m) => (
                <section key={m.key} className="space-y-3">
                  <h2 className="text-base md:text-lg font-semibold">{m.label}</h2>
                  <Grid>
                    {m.films.map((f) => (
                      <PosterCard
                        key={`${f.tmdbId}-${f.date}`}
                        item={asItem(f)}
                        size="fill"
                        libraryLook
                        // The Library's streaming-date badge; a month alone shows as just the month.
                        bottomLeft={
                          <ReleaseDateBadge date={f.date} kind="digital" text={f.exact ? undefined : monthLabel(f.date!)} />
                        }
                      />
                    ))}
                  </Grid>
                </section>
              ))}
              {upcoming.undated.length > 0 && (
                <section className="space-y-3">
                  <h2 className="text-base md:text-lg font-semibold">No date yet</h2>
                  <Grid>
                    {upcoming.undated.map((f) => (
                      <PosterCard
                        key={`${f.tmdbId}-u`}
                        item={asItem(f)}
                        size="fill"
                        libraryLook
                        bottomLeft={<ReleaseDateBadge date={null} kind="digital" text={f.when ?? f.year ?? "No date"} />}
                      />
                    ))}
                  </Grid>
                </section>
              )}
              <NotOnTmdb films={upcoming.missing} />
              {upcoming.months.length === 0 && upcoming.undated.length === 0 && upcoming.missing.length === 0 && (
                <p className="text-sm text-muted-foreground">Nothing coming on the list right now.</p>
              )}
            </div>
          ) : (
            <div className="space-y-8">
              <Grid>
                {shownReleased.slice(0, shown).map((f) => (
                  <PosterCard key={`${f.tmdbId}-r`} item={asItem(f)} size="fill" libraryLook />
                ))}
              </Grid>
              {shown < shownReleased.length ? (
                <LoadMore key={shown} onMore={more} />
              ) : (
                <NotOnTmdb films={released.missing} />
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Grid({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 gap-x-3 md:gap-x-4 gap-y-5 md:gap-y-6">
      {children}
    </div>
  );
}

/** The films TMDB does not have yet: title and date as text, each opening its Wikipedia article (or a search). */
function NotOnTmdb({ films }: { films: Film[] }) {
  const [all, setAll] = useState(false);
  if (!films.length) return null;
  const list = all ? films : films.slice(0, 20);
  return (
    <section className="space-y-2">
      <h2 className="text-base md:text-lg font-semibold">
        Not on TMDB yet <span className="text-sm font-normal text-muted-foreground">({films.length})</span>
      </h2>
      <ul className="divide-y divide-border rounded-2xl border border-border bg-surface">
        {list.map((f, i) => {
          const href = f.article
            ? `https://en.wikipedia.org/wiki/${encodeURIComponent(f.article.replace(/ /g, "_"))}`
            : `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(`${f.title} film`)}`;
          const when = f.date ? (f.exact ? shortDate(f.date) : monthLabel(f.date)) : (f.when ?? f.year ?? "");
          return (
            <li key={`${f.title}-${i}`}>
              <a href={href} target="_blank" rel="noreferrer" className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-white/[0.04]">
                <span className="min-w-0 flex-1 truncate">{f.title}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{when}</span>
                <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" />
              </a>
            </li>
          );
        })}
      </ul>
      {!all && films.length > 20 && (
        <button type="button" onClick={() => setAll(true)} className="text-sm font-medium text-primary hover:underline">
          Show all {films.length}
        </button>
      )}
    </section>
  );
}
