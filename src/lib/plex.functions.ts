import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireUser } from "@/lib/auth-middleware";

/** What Plex is playing now (for the Now playing bar). Cheap: answers are shared for 2 seconds. */
export const getNowPlaying = createServerFn({ method: "GET" })
  .middleware([requireUser])
  .handler(async () => {
    const { getNowPlaying } = await import("@/server/plex.server");
    return getNowPlaying();
  });

/** Everything the Plex page of Settings shows. */
export const getPlexState = createServerFn({ method: "GET" })
  .middleware([requireUser])
  .handler(async () => {
    const m = await import("@/server/plex.server");
    const phone = await import("@/server/plex-notify.server");
    const now = await m.getNowPlaying();
    return {
      configured: m.plexConfigured(),
      phoneConfigured: !!phone.nowPlayingWebhook(),
      phoneNotify: phone.phoneNotifyOn(),
      ok: now.ok,
      problem: now.problem,
      playing: now.items.length,
      otherUsers: now.otherUsers,
      autoMark: m.autoMarkOn(),
      recent: m.recentMarks(),
    };
  });

/** The phone notification while something plays (through Home Assistant). */
export const setPlexPhoneNotify = createServerFn({ method: "POST" })
  .middleware([requireUser])
  .inputValidator((d: unknown) => z.object({ on: z.boolean() }).parse(d))
  .handler(async ({ data }) => {
    const m = await import("@/server/plex-notify.server");
    m.setPhoneNotify(data.on);
    return { phoneNotify: m.phoneNotifyOn() };
  });

export const sendPlexPhoneTest = createServerFn({ method: "POST" })
  .middleware([requireUser])
  .handler(async () => {
    const m = await import("@/server/plex-notify.server");
    await m.sendPhoneTest();
    return { ok: true };
  });

export const setPlexAutoMark =createServerFn({ method: "POST" })
  .middleware([requireUser])
  .inputValidator((d: unknown) => z.object({ on: z.boolean() }).parse(d))
  .handler(async ({ data }) => {
    const m = await import("@/server/plex.server");
    m.setAutoMark(data.on);
    return { autoMark: m.autoMarkOn() };
  });
