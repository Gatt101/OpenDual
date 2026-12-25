// OpenDual for browsers on the owner's other computers. The desktop keeps this computer's keys, apps and phones, so what
// the screens ask about those goes to it.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { readToken } from "@opendual/host/config";
import type { OwnerControls } from "@opendual/host/owner-controls";
import { isInside } from "@opendual/host/tools-config";
import { hostClient } from "@opendual/host-client";
import { controlResults } from "@opendual/protocol/controls";
import { startWeb } from "@opendual/web";
import { z } from "zod";
import { portSchema, runWorker } from "./worker.ts";

/** Checking an app or an MCP server takes a while, and a restart follows a change. */
const CONTROL_MS = 120_000;

void runWorker({
  command: z.discriminatedUnion("cmd", [
    z.object({ cmd: z.literal("code") }),
    z.object({ cmd: z.literal("cancel"), code: z.string() }),
    z.object({ cmd: z.literal("browsers") }),
    z.object({ cmd: z.literal("sign-out"), browser: z.string().min(1) }),
  ]),
  start: ({ dataDir, hostData, ask }) => startWeb({
    dataDir,
    pageDir: join(__dirname, "../web"),
    port: 0, // Tailscale is told which one, and nobody types it
    host: async () => hostClient(portSchema.parse(await ask("host")), readToken(hostData)),
    desktop: {
      controls: Object.fromEntries(Object.keys(controlResults).map((method) =>
        [method, (...args: unknown[]) => ask("control", [{ method, args }], CONTROL_MS)])) as unknown as OwnerControls,
      restart: () => ask("restart", [], CONTROL_MS),
      isOwnFolder: (path) => isInside(realpathSync.native(hostData), path),
    },
  }),
  run: (web, command) => {
    if (command.cmd === "code") return web.link();
    if (command.cmd === "cancel") return web.cancel(command.code);
    if (command.cmd === "browsers") return web.browsers();
    return web.signOut(command.browser);
  },
  problem: (error) => error instanceof Error ? error.message : "Could not start.",
});
