import { setTimeout as wait } from "node:timers/promises";
import type { HostClient } from "@opendual/host-client";
import { HostError } from "@opendual/host-client";
import { appRoutinesSchema, proactiveOverviewSchema, routineOverviewSchema } from "@opendual/protocol";

type Host = () => Promise<Pick<HostClient, "request">>;
/** Whoever closes the window is not kept waiting for a host that does not answer. */
const ANSWER_MS = 3_000;

/**
 * Whether closing the window should leave the app running. This computer's own bots work whatever the window shows. A
 * server's work without the app, but what they tell the owner pops up only while it runs. No answer means yes: the owner
 * can still quit from the icon, while bots that stopped unnoticed would tell them nothing.
 */
export async function keepsRunning(local: Host, server?: Host, waitMs = ANSWER_MS): Promise<boolean> {
  const proactive = async (host: Host) => {
    try {
      return (await (await host()).request("/v1/proactive", proactiveOverviewSchema)).bots.some(({ level }) => level !== "off");
    } catch (error) {
      if (error instanceof HostError && error.status === 404) return false; // a server from before there were any
      throw error;
    }
  };
  const asked = Promise.all([
    proactive(local), server && proactive(server),
    local().then((host) => host.request("/v1/routines", routineOverviewSchema)).then((all) => all.some(({ routine }) => routine.kind !== "cron" || routine.enabled !== false)),
    local().then((host) => host.request("/v1/app-routines", appRoutinesSchema)).then((all) => all.some(({ enabled }) => enabled)),
  ]).then((answers) => answers.some(Boolean), () => true);
  return Promise.race([asked, wait(waitMs, true, { ref: false })]);
}
