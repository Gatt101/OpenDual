import { setTimeout as wait } from "node:timers/promises";
import type { hostService } from "./service.ts";

type Asked = Pick<ReturnType<typeof hostService>, "proactive" | "routines" | "appRoutines">;
/** Whoever closes the window is not kept waiting for a host that does not answer. */
const ANSWER_MS = 3_000;

/**
 * Whether closing the window should leave the app running: a bot tells the owner about email, or this computer has
 * something to do at a set time. A server does that by itself, and only the owner's alerts still need this app.
 */
export async function keepsRunning(service: Asked, local: boolean, waitMs = ANSWER_MS): Promise<boolean> {
  const none = <T>(ask: Promise<T>) => ask.catch(() => undefined);
  const asked = Promise.all([none(service.proactive()), local ? none(service.routines()) : undefined, local ? none(service.appRoutines()) : undefined]);
  const late = wait(waitMs, undefined, { ref: false });
  const [proactive, routines, apps] = await Promise.race([asked, late]) ?? [];
  return Boolean(proactive?.bots.some(({ level }) => level !== "off") || apps?.some(({ enabled }) => enabled)
    || routines?.some(({ routine }) => routine.kind !== "cron" || routine.enabled !== false));
}
