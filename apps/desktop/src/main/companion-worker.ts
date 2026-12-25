// The companion, which phones reach. A restarted host is on a new port, so the port is asked for whenever the host is needed.
import { startCompanion } from "@opendual/companion";
import { DEFAULT_COMPANION_PORT } from "@opendual/companion/network";
import { readToken } from "@opendual/host/config";
import { hostClient } from "@opendual/host-client";
import { deviceIdSchema } from "@opendual/secure-channel";
import { z } from "zod";
import { portSchema, runWorker } from "./worker.ts";

void runWorker({
  command: z.discriminatedUnion("cmd", [
    z.object({ cmd: z.literal("pair") }),
    z.object({ cmd: z.literal("devices") }),
    z.object({ cmd: z.literal("revoke"), deviceId: deviceIdSchema }),
    z.object({ cmd: z.literal("cancel"), deviceId: deviceIdSchema }),
  ]),
  start: ({ dataDir, hostData, smoke, ask }) => startCompanion({
    dataDir,
    // The smoke test stays on this machine, so it never triggers a firewall prompt.
    ...(smoke ? { port: 0, bind: "127.0.0.1", urls: (port: number) => [`http://127.0.0.1:${port}`] } : { port: DEFAULT_COMPANION_PORT }),
    host: async () => hostClient(portSchema.parse(await ask("host")), readToken(hostData)),
  }),
  run: (companion, command) => command.cmd === "pair" ? companion.pair()
    : command.cmd === "devices" ? companion.devices()
      : command.cmd === "cancel" ? companion.cancelPairing(command.deviceId)
        : companion.revoke(command.deviceId),
  problem: (error) => error instanceof Error && "code" in error && error.code === "EADDRINUSE"
    ? `Port ${DEFAULT_COMPANION_PORT} is in use by another program.`
    : error instanceof Error ? error.message : "Could not start phone access.",
});
