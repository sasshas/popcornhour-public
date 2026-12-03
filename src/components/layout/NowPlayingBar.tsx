import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Check, Pause } from "lucide-react";
import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { getNowPlaying } from "@/lib/plex.functions";
import { rememberPeek } from "@/lib/peek";
import { img } from "@/lib/tmdb";
import type { NowPlayingItem } from "@/server/plex.server";

const POLL_MS = 4_000;

/**
 * What Plex is playing now (see plex.server.ts). Asked every 4 seconds while the app is open and on screen; not at
 * all when Plex is not set up. Shared by the bar and AppShell (which leaves room for the bar under the page).
 */
export function useNowPlaying() {
  const { user } = useAuth();
  const fetchNow = useServerFn(getNowPlaying);
  const q = useQuery({
    queryKey: ["plex-now"],
    queryFn: () => fetchNow(),
    enabled: !!user,
    retry: false,
    refetchInterval: (query) => (query.state.data?.configured ? POLL_MS : false),
  });
  return { items: q.data?.items ?? [], ageMs: q.data?.ageMs ?? 0, receivedAt: q.dataUpdatedAt };
}

/** A clock that ticks once a second while `on`, so the progress moves between answers. */
function useSecondTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

function timeLeft(ms: number): string {
  const min = Math.max(0, Math.ceil(ms / 60_000));
  if (min < 60) return `${min} min left`;
  return `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, "0")}m left`;
}

/**
 * The Now playing bar: floats just above the bottom menu on a phone (not on movie / show pages, which have no menu),
 * and in the bottom right corner on a computer. One row per play (two at most). Tapping a row opens the movie or the
 * episode. It floats, so it never pushes the page about as it comes and goes.
 */
export function NowPlayingBar({ hideOnPhone, pathname }: { hideOnPhone: boolean; pathname: string }) {
  const all = useNowPlaying();
  // A movie playing is shown on its own page already (NowPlayingHere), so the bar leaves it out there.
  const items = all.items.filter((i) => !(i.mediaType === "movie" && pathname.replace(/\/$/, "") === `/movie/${i.tmdbId}`));
  const { ageMs, receivedAt } = all;
  const now = useSecondTick(items.some((i) => i.state === "playing"));
  if (!items.length) return null;
  // Playing ones first.
  const shown = [...items].sort((a, b) => Number(b.state === "playing") - Number(a.state === "playing")).slice(0, 2);
  return (
    <div
      className={[
        "now-playing fixed z-40 transform-gpu overflow-hidden rounded-2xl border border-white/15 bg-background/90 shadow-2xl shadow-black/50 backdrop-blur-lg",
        "inset-x-3 bottom-[calc(max(2.5rem,env(safe-area-inset-bottom))+4.75rem)]",
        "md:inset-x-auto md:bottom-6 md:right-6 md:w-[380px]",
        "animate-in fade-in slide-in-from-bottom-2 duration-300",
        hideOnPhone ? "max-md:hidden" : "",
      ].join(" ")}
    >
      <div className="divide-y divide-white/10">
        {shown.map((item) => {
          const moved = item.state === "playing" ? ageMs + Math.max(0, now - receivedAt) : 0;
          return <Row key={item.id} item={item} progressMs={Math.min(item.durationMs, item.progressMs + moved)} />;
        })}
      </div>
    </div>
  );
}

function Row({ item, progressMs, link = true }: { item: NowPlayingItem; progressMs: number; link?: boolean }) {
  const pct = item.durationMs ? Math.min(100, (progressMs / item.durationMs) * 100) : 0;
  const poster = img(item.posterPath, "w92");
  const sub =
    item.mediaType === "tv" && item.season != null
      ? `S${item.season} · E${item.episode}${item.episodeTitle ? ` · ${item.episodeTitle}` : ""}`
      : item.year
        ? String(item.year)
        : null;

  const body = (
    <>
      <div className="flex items-center gap-3 p-2 pr-3">
        {/* No data-hero: the bar stays on screen through a page change, so its poster cannot be the one that grows
            into the movie's page (two posters named hero-poster cancel the animation). */}
        <div className="aspect-[2/3] w-10 shrink-0 overflow-hidden rounded-md bg-surface ring-1 ring-white/10">
          {poster && <img src={poster} alt="" className="size-full object-cover" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-primary">
            {item.state === "paused" ? (
              <Pause className="size-3 fill-current" />
            ) : (
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-60 motion-reduce:hidden" />
                <span className="relative inline-flex size-2 rounded-full bg-primary" />
              </span>
            )}
            <span className="truncate">
              {item.state === "paused" ? "Paused" : "Now playing"}
              {item.player && <span className="font-normal normal-case tracking-normal text-muted-foreground"> · {item.player}</span>}
            </span>
          </p>
          <p className="truncate text-sm font-semibold">{item.title}</p>
          {sub && <p className="truncate text-xs text-muted-foreground">{sub}</p>}
        </div>
        <div className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">
          {item.marked ? (
            <span className="inline-flex items-center gap-1 text-primary">
              <Check className="size-3.5" /> Watched
            </span>
          ) : item.durationMs ? (
            timeLeft(item.durationMs - progressMs)
          ) : null}
        </div>
      </div>
      <div className="h-1 bg-white/10">
        <div
          className="h-full bg-primary transition-[width] duration-1000 ease-linear motion-reduce:transition-none"
          style={{ width: `${pct}%` }}
        />
      </div>
    </>
  );

  if (!item.tmdbId || !link) return <div aria-label={`Now playing: ${item.title}`}>{body}</div>;
  if (item.mediaType === "tv" && item.season != null && item.episode != null) {
    return (
      <Link
        to="/tv/$id/season/$seasonNumber/episode/$episodeNumber"
        params={{ id: String(item.tmdbId), seasonNumber: String(item.season), episodeNumber: String(item.episode) }}
        className="block active:bg-white/[0.06]"
      >
        {body}
      </Link>
    );
  }
  return (
    <Link
      to={item.mediaType === "movie" ? "/movie/$id" : "/tv/$id"}
      params={{ id: String(item.tmdbId) }}
      className="block active:bg-white/[0.06]"
      onClick={() => {
        // The page can draw its title and poster at once while the rest loads.
        rememberPeek(item.mediaType, item.tmdbId!, { title: item.title, posterPath: item.posterPath, backdropPath: item.backdropPath });
      }}
    >
      {body}
    </Link>
  );
}

/**
 * The same card, in the page: on a movie's page while that movie is playing on Plex (above the genres). Not a link,
 * as it would only open this page again. Nothing while it is not playing. The Plex answer is shared with the bar
 * (one query for the app), so it is usually there as the page opens and does not push the page down later.
 */
export function NowPlayingHere({ mediaType, tmdbId }: { mediaType: "movie" | "tv"; tmdbId: number }) {
  const { items, ageMs, receivedAt } = useNowPlaying();
  const here = items.filter((i) => i.mediaType === mediaType && i.tmdbId === tmdbId);
  const now = useSecondTick(here.some((i) => i.state === "playing"));
  if (!here.length) return null;
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface/60 animate-in fade-in duration-300">
      <div className="divide-y divide-white/10">
        {here.slice(0, 2).map((item) => {
          const moved = item.state === "playing" ? ageMs + Math.max(0, now - receivedAt) : 0;
          return <Row key={item.id} item={item} link={false} progressMs={Math.min(item.durationMs, item.progressMs + moved)} />;
        })}
      </div>
    </div>
  );
}
