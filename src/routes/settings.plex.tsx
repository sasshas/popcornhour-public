import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { BellRing, CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { getPlexState, sendPlexPhoneTest, setPlexAutoMark, setPlexPhoneNotify } from "@/lib/plex.functions";
import { Switch } from "@/components/ui/switch";
import { SettingsSubpage } from "@/components/settings/SettingsSubpage";

export const Route = createFileRoute("/settings/plex")({ component: PlexPage });

function when(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString("en-AU", { day: "numeric", month: "short" });
  const time = d.toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false });
  return `${date}, ${time}`;
}

/** Plex: whether it is connected, the auto-mark switch, and what auto-mark has marked lately. */
function PlexPage() {
  const qc = useQueryClient();
  const fetchState = useServerFn(getPlexState);
  const fetchSet = useServerFn(setPlexAutoMark);
  const { data: state } = useQuery({ queryKey: ["plex-state"], queryFn: () => fetchState(), refetchInterval: 10_000 });

  const toggle = useMutation({
    mutationFn: (on: boolean) => fetchSet({ data: { on } }),
    onMutate: (on) => {
      qc.setQueryData(["plex-state"], (s: typeof state) => (s ? { ...s, autoMark: on } : s));
    },
    onSuccess: (r) => toast.success(r.autoMark ? "Plex plays will be marked watched" : "Auto-mark is off"),
    onError: (e: Error) => {
      toast.error(`Couldn't change it: ${e.message}`);
      qc.invalidateQueries({ queryKey: ["plex-state"] });
    },
  });

  const fetchPhone = useServerFn(setPlexPhoneNotify);
  const fetchTest = useServerFn(sendPlexPhoneTest);
  const phone = useMutation({
    mutationFn: (on: boolean) => fetchPhone({ data: { on } }),
    onMutate: (on) => {
      qc.setQueryData(["plex-state"], (s: typeof state) => (s ? { ...s, phoneNotify: on } : s));
    },
    onSuccess: (r) => toast.success(r.phoneNotify ? "Phone notification is on" : "Phone notification is off"),
    onError: (e: Error) => {
      toast.error(`Couldn't change it: ${e.message}`);
      qc.invalidateQueries({ queryKey: ["plex-state"] });
    },
  });
  const test = useMutation({
    mutationFn: () => fetchTest(),
    onSuccess: () => toast.success("Test sent. It counts down for 90 seconds, then goes."),
    onError: (e: Error) => toast.error(`Test failed: ${e.message}`),
  });

  return (
    <SettingsSubpage title="Plex" hint="See what you're watching on Plex, and mark it watched here.">
      <div className="space-y-5 text-sm">
        <p>
          While something plays on your Plex server, a <span className="font-medium">Now playing</span> bar shows it
          above the menu, with how far through you are. Tap it to open the movie or episode.
        </p>

        {state && !state.configured && (
          <p className="rounded-xl bg-muted/60 px-3 py-2">
            Not connected. Set <code>PLEX_URL</code> (for example <code>http://192.168.1.10:32400</code>) and{" "}
            <code>PLEX_TOKEN</code> in <code>.env</code> and restart Popcornhour.
          </p>
        )}
        {state?.configured && state.problem && (
          <p className="rounded-xl bg-destructive/15 px-3 py-2">Can't reach Plex: {state.problem}</p>
        )}
        {state?.configured && state.ok && (
          <p className="flex items-center gap-2 text-muted-foreground">
            <CheckCircle2 className="size-4 text-primary" />
            Connected.{" "}
            {state.playing ? `Playing now: ${state.playing}.` : "Nothing playing right now."}
          </p>
        )}
        {state?.otherUsers.length ? (
          <p className="text-xs text-muted-foreground">
            Also playing, not counted as you: {state.otherUsers.join(", ")}. Only the server owner's plays count; to
            count other Plex users, list their names in <code>PLEX_USERS</code>.
          </p>
        ) : null}

        <div className="flex items-center justify-between gap-4 rounded-xl border border-border/60 px-4 py-3">
          <div>
            <label htmlFor="plex-auto-mark" className="text-sm font-medium">
              Mark watched automatically
            </label>
            <p className="text-xs text-muted-foreground">
              When a movie or episode gets 90% of the way through on Plex, it's marked watched here (a rewatch if you'd
              seen it), and Sync sends it on. Leave this off if Plex already sends your plays to Trakt, or they'd be
              counted twice.
            </p>
          </div>
          <Switch
            id="plex-auto-mark"
            checked={!!state?.autoMark}
            disabled={!state?.configured}
            onCheckedChange={(on) => toggle.mutate(on)}
          />
        </div>

        <div className="space-y-3 rounded-xl border border-border/60 px-4 py-3">
          <div className="flex items-center justify-between gap-4">
            <div>
              <label htmlFor="plex-phone" className="text-sm font-medium">
                Notification on your phone
              </label>
              <p className="text-xs text-muted-foreground">
                While something plays, a pinned notification shows it: the poster, title, episode and device, a
                progress bar and a countdown to the end. It updates by itself and goes when you stop. Tap it to open
                the page here. Needs Android 16 and the Home Assistant app.
              </p>
            </div>
            <Switch
              id="plex-phone"
              checked={!!state?.phoneNotify}
              disabled={!state?.configured || !state?.phoneConfigured}
              onCheckedChange={(on) => phone.mutate(on)}
            />
          </div>
          {state && !state.phoneConfigured && (
            <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs">
              Set <code>HA_NOW_PLAYING_WEBHOOK_URL</code> in <code>.env</code> to a Home Assistant webhook whose
              automation passes title, message and data to your phone, and restart Popcornhour.
            </p>
          )}
          {state?.phoneConfigured && (
            <button
              onClick={() => test.mutate()}
              disabled={test.isPending}
              className="inline-flex items-center gap-2 rounded-full border border-border px-4 py-2 text-sm font-medium hover:bg-white/[0.04] disabled:opacity-50"
            >
              {test.isPending ? <Loader2 className="size-4 animate-spin" /> : <BellRing className="size-4" />}
              Send a test
            </button>
          )}
        </div>

        {state?.recent.length ? (
          <div>
            <p className="text-sm font-medium">Marked from Plex lately</p>
            <ul className="mt-2 divide-y divide-border/60 rounded-xl border border-border/60">
              {state.recent.map((m) => (
                <li key={`${m.at}-${m.tmdbId}`} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <Link
                    to={m.mediaType === "movie" ? "/movie/$id" : "/tv/$id"}
                    params={{ id: String(m.tmdbId) }}
                    className="min-w-0 truncate hover:underline"
                  >
                    {m.title}
                    {m.season != null && (
                      <span className="text-muted-foreground">
                        {" "}
                        · S{m.season} · E{m.episode}
                      </span>
                    )}
                    {m.rewatch && <span className="text-muted-foreground"> · rewatch</span>}
                  </Link>
                  <span className="shrink-0 text-xs text-muted-foreground">{when(m.at)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </SettingsSubpage>
  );
}
