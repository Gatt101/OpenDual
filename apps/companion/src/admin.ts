import { chmodSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import type { ServerAccess } from "./access.ts";
import type { startCompanion } from "./companion.ts";
import { terminalQr } from "./network.ts";

type Companion = Awaited<ReturnType<typeof startCompanion>>;

/** What the owner types in a terminal. */
export function command(companion: Companion, verb?: string, id?: string): string {
  if (verb === "pair" && id === undefined) {
    const offer = companion.pair();
    return `${terminalQr(offer.qr)}\nScan with OpenDual before ${new Date(offer.expiresAt).toISOString()}.\n`;
  }
  if (verb === "devices" && id === undefined) {
    return companion.devices().map((device) =>
      `${device.id}  ${device.status}  ${JSON.stringify(device.name ?? "")}\n`).join("") || "No devices.\n";
  }
  if (verb === "revoke" && id) return companion.revoke(id) ? "Removed.\n" : "No such device.\n";
  throw new Error("Use pair, devices, or revoke <id>.");
}

/** The same socket answers the host in JSON, for the desktop app, and the terminal in text. */
async function answer(access: ServerAccess, verb?: string, id?: string): Promise<string> {
  if (verb === "state") return JSON.stringify(access.state());
  if (verb === "on" || verb === "off") return JSON.stringify(await access.set(verb === "on"));
  const companion = access.current();
  // Also what the service's health check reads: off is a choice, not a failure.
  if (!companion && verb === "devices") return "Phone access is off.\n";
  if (!companion) throw new Error("Phone access is off.");
  if (verb === "offer") {
    const { link: _link, ...view } = companion.pair();
    return JSON.stringify(view);
  }
  if (verb === "remove" && id) return JSON.stringify(companion.revoke(id));
  if (verb === "cancel" && id) return JSON.stringify(companion.cancelPairing(id));
  return command(companion, verb, id);
}

export async function listenAdmin(path: string, access: ServerAccess) {
  const server = createServer({ requestTimeout: 5_000, headersTimeout: 5_000 }, (req, res) => {
    void (async () => {
      if (req.method !== "POST") throw new Error("Expected POST.");
      const [, verb, id, extra] = (req.url ?? "").split("/");
      if (extra !== undefined) throw new Error("Invalid command.");
      res.end(await answer(access, verb, id && decodeURIComponent(id)));
    })().catch(() => { res.writeHead(400).end("Command failed. Check the command and companion address.\n"); });
  });
  server.listen(path);
  await once(server, "listening");
  chmodSync(path, 0o600);
  return async () => {
    const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await stopped;
  };
}
