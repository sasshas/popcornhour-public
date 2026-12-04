import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { img } from "@/lib/tmdb";
import type { Original } from "@/hooks/use-originals";

/**
 * "Netflix Original" on a movie page, first in the genre row: the service's logo and the label, tinted a little so it
 * stands apart from the plain genre chips. Tapping it opens that service's Originals page. See
 * src/server/originals.server.ts for how a film is judged an original.
 */
export function OriginalChip({ original }: { original: Original }) {
  const why =
    original.why === "list"
      ? `On Wikipedia's lists of ${original.label.replace(/ Original$/, "")} originals`
      : `Made by ${original.name} and only streamed there`;
  return (
    <Link
      to="/originals/$service"
      params={{ service: original.service }}
      className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/15 py-0.5 pl-0.5 pr-2 text-xs font-semibold text-foreground hover:bg-primary/25"
      title={`${why}. See all ${original.name} originals`}
    >
      {/* no-glass: a solid logo, so the liquid-glass blur (styles.css) would only cost drawing time. */}
      <span className="no-glass size-6 shrink-0 overflow-hidden rounded-full border border-white bg-surface">
        {original.logo && <img src={img(original.logo, "w92")!} alt="" className="size-full object-cover" />}
      </span>
      {original.label}
      <ChevronRight className="-ml-0.5 size-3.5 text-muted-foreground" />
    </Link>
  );
}

/** "Only on Netflix · not for rent or sale", under the genre row, when that holds (US). */
export function originalNote(original: Original): string | null {
  return original.exclusive ? `Only on ${original.name} · not for rent or sale in the US` : null;
}
