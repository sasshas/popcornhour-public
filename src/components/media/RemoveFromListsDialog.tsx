import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { img } from "@/lib/tmdb";

export type ListChoice = { id: string; name: string; preview_posters?: { poster_path: string | null }[] };

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** The lists the title is on. All are ticked when the popup opens. */
  lists: ListChoice[];
  onRemove: (listIds: string[]) => void;
};

/**
 * Asked after a movie is marked watched while it is on one or more lists: "Remove from your lists?", one tick box
 * per list (all ticked). Keep leaves every list as it is.
 */
export function RemoveFromListsDialog({ open, onOpenChange, title, lists, onRemove }: Props) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (open) setPicked(new Set(lists.map((l) => l.id)));
  }, [open, lists]);

  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const one = lists.length === 1;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-center text-xl">{one ? "Remove from list?" : "Remove from your lists?"}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground text-center">
          {title} is marked watched. It is still on {one ? "this list" : "these lists"}:
        </p>
        <div className="max-h-72 overflow-y-auto -mx-1 px-1 divide-y divide-border/60">
          {lists.map((l) => {
            const previews = (l.preview_posters ?? []).slice(0, 3);
            return (
              <label key={l.id} className="flex items-center gap-3 py-3 cursor-pointer">
                <div className="flex shrink-0 w-10 aspect-[2/3] rounded-md overflow-hidden bg-surface">
                  {previews.map((p, i) => {
                    const src = img(p.poster_path, "w185");
                    return (
                      <div key={i} className="flex-1 h-full overflow-hidden">
                        {src && <img src={src} alt="" className="w-full h-full object-cover" />}
                      </div>
                    );
                  })}
                </div>
                <span className="min-w-0 flex-1 text-sm font-medium truncate">{l.name}</span>
                <Checkbox
                  checked={picked.has(l.id)}
                  onCheckedChange={() => toggle(l.id)}
                  aria-label={`Remove from ${l.name}`}
                  className="size-5"
                />
              </label>
            );
          })}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="px-4 py-2 text-sm text-muted-foreground hover:text-foreground"
          >
            Keep
          </button>
          <button
            type="button"
            disabled={picked.size === 0}
            onClick={() => {
              onRemove([...picked]);
              onOpenChange(false);
            }}
            className="px-4 py-2 text-sm font-medium text-primary hover:opacity-90 disabled:opacity-40"
          >
            Remove
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
