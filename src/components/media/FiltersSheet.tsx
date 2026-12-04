import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FloatingSheet } from "@/components/ui/floating-sheet";
import { CountryRadioGroup } from "@/components/media/CountryRadioGroup";
import { useMenuEdgeGap } from "@/hooks/use-fullscreen-mode";
import { regionName } from "@/lib/region";
import type { Original } from "@/hooks/use-originals";

type OriginalKey = Original["service"];

/**
 * The Filter button and the "Filters" panel it opens, shared by the Library and a list's page so the two look and
 * work the same. The page keeps the state (which genres are picked, its own switch); this only draws it.
 */

/** Each genre found among `rows`, A-Z, with how many have it. A picked genre none of them has is kept (with 0), so it can be unpicked. */
export function genreCounts<T>(
  rows: readonly T[],
  genresOf: (row: T) => readonly string[] | null,
  picked: readonly string[],
): [genre: string, count: number][] {
  const counts = new Map<string, number>();
  for (const r of rows) for (const g of genresOf(r) ?? []) counts.set(g, (counts.get(g) ?? 0) + 1);
  for (const g of picked) if (!counts.has(g)) counts.set(g, 0);
  return [...counts].sort((a, b) => a[0].localeCompare(b[0]));
}

/** The rows that have any of the picked genres (all of them when none is picked). */
export function withGenres<T>(rows: T[], genresOf: (row: T) => readonly string[] | null, picked: readonly string[]): T[] {
  if (picked.length === 0) return rows;
  const set = new Set(picked);
  return rows.filter((r) => genresOf(r)?.some((g) => set.has(g)));
}

/** "Comedy", or "these genres" when more than one is picked: for "Nothing here in …". */
export function pickedGenresLabel(picked: readonly string[]): string {
  return picked.length === 1 ? picked[0] : "these genres";
}

/**
 * Filters > Streaming originals (movies only): everything, only a service's own films ("Netflix Original"), or none
 * of them. With "only", picking services narrows it to theirs (none picked = every service's).
 */
export type OriginalsShow = "all" | "only" | "hide";
export type OriginalsFilter = { show: OriginalsShow; services: OriginalKey[] };
export const NO_ORIGINALS_FILTER: OriginalsFilter = { show: "all", services: [] };

/** A saved Originals choice, or the default when it is not the right shape. */
export function readOriginalsFilter(v: unknown): OriginalsFilter {
  if (!v || typeof v !== "object") return NO_ORIGINALS_FILTER;
  const o = v as Partial<OriginalsFilter>;
  const show: OriginalsShow = o.show === "only" || o.show === "hide" ? o.show : "all";
  const services = Array.isArray(o.services)
    ? o.services.filter((s): s is OriginalKey => typeof s === "string" && s in ORIGINAL_NAMES)
    : [];
  return { show, services };
}

/** The services' names, in the order the chips show them. */
export const ORIGINAL_NAMES: Record<OriginalKey, string> = {
  netflix: "Netflix",
  apple: "Apple TV",
  prime: "Prime Video",
  disney: "Disney+",
  hbo: "HBO Max",
  paramount: "Paramount+",
  peacock: "Peacock",
  hulu: "Hulu",
  mgm: "MGM+",
  starz: "Starz",
};

/**
 * The rows the Originals filter leaves. `originalOf` gives a row's answer: an original, null (not one, or a show), or
 * undefined while it is still being looked up (left out under "only", kept under "hide").
 */
export function withOriginals<T>(
  rows: T[],
  originalOf: (row: T) => Original | null | undefined,
  f: OriginalsFilter,
): T[] {
  if (f.show === "all") return rows;
  if (f.show === "hide") return rows.filter((r) => !originalOf(r));
  const picked = new Set(f.services);
  return rows.filter((r) => {
    const o = originalOf(r);
    return !!o && (picked.size === 0 || picked.has(o.service));
  });
}

/** How many of `rows` are each service's originals (for the chips' tooltips and which chips show). */
export function originalCounts<T>(rows: readonly T[], originalOf: (row: T) => Original | null | undefined) {
  const out = new Map<OriginalKey, number>();
  for (const r of rows) {
    const o = originalOf(r);
    if (o) out.set(o.service, (out.get(o.service) ?? 0) + 1);
  }
  return out;
}

/** "Netflix originals", "Originals", "No originals": the Filter button's tag and the empty grid's message. */
export function originalsLabel(f: OriginalsFilter): string | null {
  if (f.show === "hide") return "No originals";
  if (f.show !== "only") return null;
  return f.services.length === 1 ? `${ORIGINAL_NAMES[f.services[0]]} originals` : "Originals";
}

export function FilterButton({
  onClick,
  pickedGenres,
  region,
  originals,
}: {
  onClick: () => void;
  pickedGenres: readonly string[];
  region: string | null;
  /** The Originals filter in use, if any (shown as a tag). */
  originals?: OriginalsFilter | null;
}) {
  const origTag = originals ? originalsLabel(originals) : null;
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-2 rounded-full bg-surface border border-border px-3 py-1.5 text-xs hover:border-primary/50"
      title="Filters"
    >
      <SlidersHorizontal className="size-3.5" />
      Filter
      {pickedGenres.length > 0 && (
        <span className="max-w-28 truncate rounded-full bg-primary text-primary-foreground px-1.5 text-[10px] font-semibold">
          {pickedGenres.length === 1 ? pickedGenres[0] : `${pickedGenres.length} genres`}
        </span>
      )}
      {origTag && (
        <span className="max-w-28 truncate rounded-full bg-primary text-primary-foreground px-1.5 text-[10px] font-semibold">
          {origTag}
        </span>
      )}
      {region && <span className="rounded-full bg-primary/15 text-primary px-1.5 text-[10px] font-semibold">{region}</span>}
    </button>
  );
}

/**
 * "Released means": the two modes of the Library's and a list's first pill and Upcoming (src/lib/upcoming.ts).
 *   At home (default)  a movie counts as out once it can be streamed, rented or bought; sorted by streaming date.
 *   Anywhere           out in cinemas counts too; sorted by release date.
 * Stored by each page as its old "Include movies in cinemas" switch (anywhere = on), so a saved choice carries over.
 */
export type ReleasedMeans = {
  anywhere: boolean;
  onChange: (anywhere: boolean) => void;
};

const RELEASED_MEANS = [
  { anywhere: false, label: "At home", hint: "Streaming, rent or buy. Sorted by streaming date." },
  { anywhere: true, label: "Anywhere", hint: "Cinemas count too. Sorted by release date." },
] as const;

export function FiltersSheet({
  open,
  onOpenChange,
  releasedMeans,
  genres,
  pickedGenres,
  onToggleGenre,
  genresLoading,
  region,
  onClearAll,
  originals,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Filters > Streaming originals (movies only); none when absent. */
  originals?: {
    filter: OriginalsFilter;
    onChange: (f: OriginalsFilter) => void;
    /** How many titles here are each service's originals. */
    counts: ReadonlyMap<OriginalKey, number>;
    /** Still being looked up. */
    loading: boolean;
  } | null;
  /** The "Released means" picker at the top (on the pills it changes); none when absent. */
  releasedMeans?: ReleasedMeans | null;
  genres: readonly (readonly [string, number])[];
  pickedGenres: readonly string[];
  onToggleGenre: (genre: string, on: boolean) => void;
  /** The genres are still being looked up (shows "Loading…" instead of "None found"). */
  genresLoading: boolean;
  region: string | null;
  /** Unpicks the genres and sets "Released means" back to At home. "Clear all" shows only when there is something to clear. */
  onClearAll: () => void;
}) {
  const menuEdgeGap = useMenuEdgeGap(); // keeps the country menu clear of the status bar in fullscreen
  const canClear = pickedGenres.length > 0 || !!releasedMeans?.anywhere || (!!originals && originals.filter.show !== "all");
  return (
    <FloatingSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Filters"
      action={
        canClear && (
          <button
            type="button"
            onClick={onClearAll}
            className="rounded-full px-2 py-1 text-[15px] font-medium text-primary hover:bg-primary/10"
          >
            Clear all
          </button>
        )
      }
    >
      {/* Scrolls inside when the genres and the rest do not fit (a long TV list on a short phone). */}
      <div className="-mx-5 max-h-[min(70dvh,36rem)] space-y-6 overflow-y-auto px-5 pb-1">
        {releasedMeans && (
          <section>
            <h3 className="mb-3 text-base font-semibold">Released means</h3>
            <div className="grid grid-cols-2 gap-1 rounded-2xl bg-white/[0.07] p-1" role="radiogroup" aria-label="Released means">
              {RELEASED_MEANS.map((o) => {
                const on = releasedMeans.anywhere === o.anywhere;
                return (
                  <button
                    key={o.label}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => !on && releasedMeans.onChange(o.anywhere)}
                    className={[
                      "rounded-xl px-3 py-2.5 text-[15px] font-medium transition active:scale-95",
                      on ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                    ].join(" ")}
                  >
                    {o.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 px-1 text-xs text-muted-foreground">
              {RELEASED_MEANS.find((o) => o.anywhere === releasedMeans.anywhere)!.hint}
            </p>
          </section>
        )}
        {originals && <OriginalsSection {...originals} />}
        <section>
          <h3 className="mb-3 text-base font-semibold">Genres</h3>
          {genres.length === 0 ? (
            <p className="text-sm text-muted-foreground">{genresLoading ? "Loading…" : "None found"}</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {genres.map(([g, count]) => {
                const on = pickedGenres.includes(g);
                return (
                  <button
                    key={g}
                    type="button"
                    aria-pressed={on}
                    title={`${count} ${count === 1 ? "title" : "titles"}`}
                    onClick={() => onToggleGenre(g, !on)}
                    className={[
                      "rounded-xl px-3.5 py-2 text-[15px] font-medium transition active:scale-95",
                      on ? "bg-primary text-primary-foreground" : "bg-white/[0.07] hover:bg-white/[0.13]",
                    ].join(" ")}
                  >
                    {g}
                  </button>
                );
              })}
            </div>
          )}
        </section>
        <section>
          <h3 className="mb-3 text-base font-semibold">
            Streaming country <span className="text-xs font-normal text-muted-foreground">via JustWatch</span>
          </h3>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-3 rounded-2xl bg-white/[0.07] px-4 py-3.5 text-[15px] font-medium hover:bg-white/[0.13]"
              >
                {region ? regionName(region) : "Choose a country"}
                <ChevronDown className="size-4 text-muted-foreground" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              collisionPadding={menuEdgeGap}
              className="w-60 max-h-[min(70dvh,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto"
            >
              <CountryRadioGroup region={region} />
            </DropdownMenuContent>
          </DropdownMenu>
        </section>
      </div>
    </FloatingSheet>
  );
}

const ORIGINALS_SHOW = [
  { show: "all", label: "Everything" },
  { show: "only", label: "Originals only" },
  { show: "hide", label: "Hide originals" },
] as const;

/** Filters > Streaming originals: Everything / Originals only / Hide originals, then (with "only") the services. */
function OriginalsSection({
  filter,
  onChange,
  counts,
  loading,
}: {
  filter: OriginalsFilter;
  onChange: (f: OriginalsFilter) => void;
  counts: ReadonlyMap<OriginalKey, number>;
  loading: boolean;
}) {
  // Services with an original here, plus any picked one (so it can be unpicked).
  const services = (Object.keys(ORIGINAL_NAMES) as OriginalKey[]).filter(
    (s) => (counts.get(s) ?? 0) > 0 || filter.services.includes(s),
  );
  return (
    <section>
      <h3 className="mb-3 text-base font-semibold">Streaming originals</h3>
      <div className="grid grid-cols-3 gap-1 rounded-2xl bg-white/[0.07] p-1" role="radiogroup" aria-label="Streaming originals">
        {ORIGINALS_SHOW.map((o) => {
          const on = filter.show === o.show;
          return (
            <button
              key={o.show}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => !on && onChange({ ...filter, show: o.show })}
              className={[
                "rounded-xl px-2 py-2.5 text-[14px] font-medium leading-tight transition active:scale-95",
                on ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              ].join(" ")}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      {filter.show === "only" && (
        <div className="mt-3">
          {services.length === 0 ? (
            <p className="px-1 text-sm text-muted-foreground">{loading ? "Loading…" : "No originals here"}</p>
          ) : (
            <>
              <p className="mb-2 px-1 text-xs text-muted-foreground">Which service (none picked = all of them)</p>
              <div className="flex flex-wrap gap-2">
                {services.map((s) => {
                  const on = filter.services.includes(s);
                  const n = counts.get(s) ?? 0;
                  return (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={on}
                      title={`${n} ${n === 1 ? "movie" : "movies"}`}
                      onClick={() =>
                        onChange({
                          ...filter,
                          services: on ? filter.services.filter((x) => x !== s) : [...filter.services, s],
                        })
                      }
                      className={[
                        "rounded-xl px-3.5 py-2 text-[15px] font-medium transition active:scale-95",
                        on ? "bg-primary text-primary-foreground" : "bg-white/[0.07] hover:bg-white/[0.13]",
                      ].join(" ")}
                    >
                      {ORIGINAL_NAMES[s]}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
      <p className="mt-2 px-1 text-xs text-muted-foreground">
        A streaming service&apos;s own films, from Wikipedia&apos;s lists and who made them.
      </p>
    </section>
  );
}
