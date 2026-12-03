import { Link } from "@tanstack/react-router";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackButton } from "@/components/layout/AppShell";
import { LoadMore } from "@/components/media/LoadMore";
import { markHeroPoster } from "@/lib/peek";
import { img } from "@/lib/tmdb";
import type { CastEntry, CrewEntry } from "@/lib/tmdb.functions";

/** The "See all" link beside a movie's or show's "Top cast" heading: opens its cast & crew page. */
export function SeeAllCast({ type, id }: { type: "movie" | "tv"; id: number }) {
  const className =
    "-mr-1 inline-flex items-center gap-0.5 rounded-full px-2 py-1 text-sm font-medium text-primary hover:bg-primary/10";
  const label = (
    <>
      See all
      <ChevronRight className="size-4" />
    </>
  );
  return type === "movie" ? (
    <Link to="/movie/$id/cast" params={{ id: String(id) }} className={className}>{label}</Link>
  ) : (
    <Link to="/tv/$id/cast" params={{ id: String(id) }} className={className}>{label}</Link>
  );
}

/** People drawn at a time (ten rows of four on a phone): a long-running show can have hundreds. */
const PAGE_SIZE = 40;

/** How many people each visit had drawn, by browser-history entry, so Back from a person scrolls to the same place. */
const drawnByEntry = new Map<string, number>();
const historyEntry = () =>
  typeof window === "undefined" ? undefined : (window.history.state?.__TSR_key as string | undefined);

/** Crew departments in the order a film's credits usually run; any TMDB adds later go after these. */
const DEPARTMENTS = [
  "Directing",
  "Writing",
  "Production",
  "Camera",
  "Editing",
  "Sound",
  "Art",
  "Visual Effects",
  "Costume & Make-Up",
  "Lighting",
  "Crew",
];
/** Within a department, the lead jobs come first (the director before the assistant directors, and so on). */
const LEAD_JOBS = [
  "Director",
  "Screenplay",
  "Writer",
  "Novel",
  "Story",
  "Creator",
  "Producer",
  "Executive Producer",
  "Director of Photography",
  "Editor",
  "Original Music Composer",
  "Production Design",
  "Visual Effects Supervisor",
  "Costume Design",
];
const rankOf = (list: string[], v: string) => {
  const i = list.indexOf(v);
  return i < 0 ? list.length : i;
};

type CrewPerson = { id: number; name: string; profile_path: string | null; jobs: string[]; rank: number };

/** The crew by department, each person once per department with all their jobs there. */
function groupCrew(crew: CrewEntry[]): { department: string; people: CrewPerson[] }[] {
  const byDept = new Map<string, Map<number, CrewPerson>>();
  for (const c of crew) {
    let people = byDept.get(c.department);
    if (!people) byDept.set(c.department, (people = new Map()));
    let person = people.get(c.id);
    if (!person) people.set(c.id, (person = { id: c.id, name: c.name, profile_path: c.profile_path, jobs: [], rank: LEAD_JOBS.length }));
    if (c.job && !person.jobs.includes(c.job)) {
      person.jobs.push(c.job);
      person.rank = Math.min(person.rank, rankOf(LEAD_JOBS, c.job));
    }
  }
  return [...byDept.entries()]
    .sort(([a], [b]) => rankOf(DEPARTMENTS, a) - rankOf(DEPARTMENTS, b) || a.localeCompare(b))
    // A stable sort: people with the same rank keep TMDB's order.
    .map(([department, people]) => ({ department, people: [...people.values()].sort((a, b) => a.rank - b.rank) }));
}

/**
 * A movie's or show's cast and crew: the cast as photos with the part each plays, then the crew by
 * department as small name chips. Every person opens their own page. `cast` and `crew` are undefined while they
 * load (a placeholder grid holds the place).
 */
export function CastPage({
  title,
  cast,
  crew,
  isError,
  onRetry,
}: {
  title: string | undefined;
  cast: CastEntry[] | undefined;
  crew: CrewEntry[] | undefined;
  isError: boolean;
  onRetry: () => void;
}) {
  const entry = useRef<string | undefined>(undefined);
  const [shown, setShown] = useState(() => {
    entry.current = historyEntry();
    return (entry.current && drawnByEntry.get(entry.current)) || PAGE_SIZE;
  });
  useEffect(() => {
    if (entry.current) drawnByEntry.set(entry.current, shown);
  }, [shown]);
  const more = useCallback(() => setShown((n) => n + PAGE_SIZE), []);
  const departments = useMemo(() => groupCrew(crew ?? []), [crew]);
  // The crew is drawn once the whole cast is (it sits below it, so it is only reached after scrolling past them all).
  const castDone = !!cast && shown >= cast.length;

  return (
    <div className="px-4 md:px-10 py-4 md:py-10 space-y-6">
      <div className="flex items-center gap-3">
        <BackButton className="grid size-10 shrink-0 place-items-center rounded-full border border-border bg-surface hover:bg-surface-elevated">
          <ArrowLeft className="size-5" />
        </BackButton>
        <div className="min-w-0">
          <h1 className="text-xl md:text-4xl font-bold tracking-tight truncate">Cast &amp; crew</h1>
          {/* Held at one line's height while loading, so the page does not move down when it arrives. */}
          <p className="min-h-5 text-sm text-muted-foreground truncate">{title}</p>
        </div>
      </div>

      {isError && !cast ? (
        <div className="space-y-3">
          <p className="text-destructive font-medium">Couldn't load the cast.</p>
          <button onClick={onRetry} className="rounded-full border border-border bg-surface px-4 py-2 text-sm font-medium hover:bg-surface-elevated">
            Try again
          </button>
        </div>
      ) : (
        <>
          <section>
            <h2 className="mb-3 text-lg md:text-xl font-semibold">
              Cast{cast ? <span className="font-normal text-muted-foreground"> ({cast.length})</span> : null}
            </h2>
            {cast && cast.length === 0 ? (
              <p className="text-sm text-muted-foreground">TMDB has no cast listed.</p>
            ) : (
              <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-7 lg:grid-cols-9 xl:grid-cols-10 gap-x-2 md:gap-x-3 gap-y-4 md:gap-y-5">
                {cast
                  ? cast.slice(0, shown).map((c) => <CastCard key={c.id} person={c} />)
                  : Array.from({ length: 12 }, (_, i) => (
                      <div key={i} aria-hidden className="flex flex-col items-center">
                        <div className="aspect-[2/3] w-full rounded-xl bg-surface ring-1 ring-border animate-pulse" />
                        <div className="mt-2 h-3 w-3/4 rounded bg-surface" />
                        <div className="mt-1.5 h-2.5 w-1/2 rounded bg-surface" />
                      </div>
                    ))}
              </div>
            )}
            {cast && shown < cast.length && <LoadMore key={shown} onMore={more} />}
          </section>

          {castDone && departments.length > 0 && (
            <section className="space-y-4">
              <h2 className="text-lg md:text-xl font-semibold">Crew</h2>
              {departments.map((d) => (
                <div key={d.department}>
                  <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{d.department}</h3>
                  <div className="flex flex-wrap gap-1.5 md:gap-2">
                    {d.people.map((p) => (
                      <CrewChip key={p.id} person={p} />
                    ))}
                  </div>
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}

function CastCard({ person: c }: { person: CastEntry }) {
  return (
    <Link
      to="/person/$id"
      params={{ id: String(c.id) }}
      className="group flex min-w-0 flex-col items-center text-center"
      onClick={(e) => markHeroPoster(e.currentTarget)}
    >
      {/* The photo's own tall shape, as in the "Top cast" row: TMDB's photos are 2:3 portraits, and a circle (tried
          first) cut off hair and shoulders. */}
      <div data-hero={`person:${c.id}`} className="aspect-[2/3] w-full overflow-hidden rounded-xl bg-surface ring-1 ring-border">
        {c.profile_path ? (
          // The same picture file as the "Top cast" row, so the first ones are already downloaded.
          <img
            src={img(c.profile_path, "w185")!}
            alt={c.name}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
          />
        ) : (
          <div className="grid h-full w-full place-items-center text-sm font-semibold text-muted-foreground">{initials(c.name)}</div>
        )}
      </div>
      <p className="mt-1.5 w-full text-[11px] md:text-xs font-semibold leading-tight line-clamp-2">{c.name}</p>
      {c.character && (
        <p className="mt-0.5 w-full text-[10px] md:text-[11px] leading-tight text-muted-foreground line-clamp-2">{c.character}</p>
      )}
      {c.episodes !== undefined && c.episodes > 0 && (
        <p className="mt-0.5 text-[10px] text-muted-foreground/80">
          {c.episodes} {c.episodes === 1 ? "ep" : "eps"}
        </p>
      )}
    </Link>
  );
}

function CrewChip({ person: p }: { person: CrewPerson }) {
  const jobs = p.jobs.join(", ");
  return (
    <Link
      to="/person/$id"
      params={{ id: String(p.id) }}
      title={jobs ? `${p.name} · ${jobs}` : p.name}
      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-surface py-1 pl-1 pr-3 text-xs transition hover:border-primary/50 active:scale-95"
    >
      {p.profile_path ? (
        <img
          src={img(p.profile_path, "w45")!}
          alt=""
          loading="lazy"
          decoding="async"
          className="size-6 shrink-0 rounded-full object-cover object-top"
        />
      ) : (
        <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-surface-elevated text-[9px] font-semibold text-muted-foreground">
          {initials(p.name)}
        </span>
      )}
      <span className="min-w-0 truncate">
        <span className="font-medium">{p.name}</span>
        {jobs && <span className="text-muted-foreground"> · {jobs}</span>}
      </span>
    </Link>
  );
}

/** "Dan Channing-Williams" → "DC", for a person with no photo. */
function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}
