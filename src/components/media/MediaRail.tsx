import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { PosterCard } from "./PosterCard";
import type { MediaItem } from "@/lib/tmdb";
import type { BrowseCategory } from "@/lib/browse";

/** The "See more" look, for a row whose full list is not a Browse page (Home's Streaming originals). */
export const SEE_MORE_CLASS =
  "-mr-1 inline-flex items-center gap-0.5 rounded-full px-2 py-1 text-sm font-medium text-primary hover:bg-primary/10";

/**
 * A horizontally scrolling row of posters. `seeMore` adds a "See more" link to that list's full grid page (or
 * `seeMoreLink`, a link of the row's own). `limit` draws only the first few posters (Home uses it to appear faster; the
 * rest are added a moment later). `bottomLeftOf` puts a pill in a poster's bottom left corner (a release date).
 */
export function MediaRail({
  title,
  items,
  size,
  seeMore,
  seeMoreLink,
  limit,
  bottomLeftOf,
  libraryLook,
}: {
  title: string;
  items: MediaItem[];
  size?: "sm" | "md" | "lg";
  seeMore?: BrowseCategory;
  seeMoreLink?: ReactNode;
  limit?: number;
  bottomLeftOf?: (item: MediaItem) => ReactNode;
  /** The Library's poster look (see PosterCard). */
  libraryLook?: boolean;
}) {
  if (!items?.length) return null;
  return (
    <section className="space-y-3">
      <div className="flex items-end justify-between px-1">
        <h2 className="text-lg md:text-xl font-semibold tracking-tight">{title}</h2>
        {seeMore ? (
          <Link to="/browse/$category" params={{ category: seeMore }} className={SEE_MORE_CLASS}>
            See more
            <ChevronRight className="size-4" />
          </Link>
        ) : (
          seeMoreLink
        )}
      </div>
      <div className="flex gap-3 md:gap-4 overflow-x-auto scrollbar-none -mx-4 px-4 md:-mx-6 md:px-6 pt-2 -mt-2 pb-1">
        {(limit === undefined ? items : items.slice(0, limit)).map((it) => (
          <PosterCard key={`${it.media_type ?? "x"}-${it.id}`} item={it} size={size} bottomLeft={bottomLeftOf?.(it)} libraryLook={libraryLook} />
        ))}
      </div>
    </section>
  );
}
