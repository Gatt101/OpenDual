// Phone access on a server: whether the companion listens, and where. The owner turns it on or off from the desktop
// app, through the host and the private admin socket. Until they do, `opendual phone-access` decides, as before.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PhoneState } from "@opendual/protocol/controls";
import type { Companion } from "./companion.ts";

const RETRY_MS = 15_000;
const NO_TAILSCALE = "This server has no Tailscale address. Install Tailscale on the server and on your phone, sign in to the same account on both, then turn phone access on again.";

export interface ServerAccess {
  /** The companion while it listens. */
  current(): Companion | undefined;
  state(): PhoneState;
  set(on: boolean): Promise<PhoneState>;
  close(): Promise<void>;
}

export async function serverAccess({ dataDir, bind, start, tailnet }: {
  dataDir: string;
  /** The address the server's own configuration gives. */
  bind: string;
  start(bind: string): Promise<Companion>;
  /** This server's Tailscale address, when it has one. */
  tailnet(): string | undefined;
}): Promise<ServerAccess> {
  const file = join(dataDir, "access.json");
  /** The owner's choice in the app, if they made one. */
  const chosen = (): boolean | undefined => {
    try {
      const { enabled } = JSON.parse(readFileSync(file, "utf8")) as { enabled?: unknown };
      return typeof enabled === "boolean" ? enabled : undefined;
    } catch {
      return undefined;
    }
  };
  let companion: Companion | undefined;
  let error: string | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let turn: Promise<unknown> = Promise.resolve();

  /** Makes what is running match what is chosen. */
  async function apply(): Promise<void> {
    clearTimeout(retry);
    await companion?.close();
    companion = undefined;
    error = null;
    const choice = chosen();
    if (closed || choice === false) return;
    const address = choice ? tailnet() : bind;
    if (address) {
      try {
        companion = await start(address);
        return;
      } catch (cause) {
        if (choice === undefined) throw cause; // the service reports it, and systemd tries again
        error = "Phone access could not start on this server's Tailscale address.";
      }
    } else error = NO_TAILSCALE;
    // Tailscale may still be starting after a reboot.
    retry = setTimeout(() => void queued(apply).catch(() => {}), RETRY_MS);
    retry.unref();
  }
  function queued<T>(work: () => Promise<T>): Promise<T> {
    const next = turn.then(work);
    turn = next.catch(() => {});
    return next;
  }
  const state = (): PhoneState => {
    // Listening only to this server itself, where no phone can reach it, is not phone access the owner would recognise.
    const reachable = Boolean(companion) && !companion!.urls.every((url) => new URL(url).hostname === "127.0.0.1");
    return { enabled: chosen() ?? reachable, running: reachable, urls: reachable ? companion!.urls : [], devices: companion?.devices() ?? [], error };
  };
  await queued(apply);
  return {
    current: () => companion,
    state,
    set: (on) => queued(async () => {
      writeFileSync(file, JSON.stringify({ enabled: on }), { mode: 0o600 });
      await apply();
      return state();
    }),
    close: () => queued(async () => {
      closed = true;
      await apply();
    }),
  };
}
