// Terminal companion, next to `pnpm host`. Commands are typed here, so there is no admin endpoint on the network.
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { localConfig, readToken } from "@opendual/host/config";
import { hostClient } from "@opendual/host-client";
import { startCompanion } from "./companion.ts";
import { DEFAULT_COMPANION_PORT, terminalQr } from "./network.ts";

const host = localConfig();
const port = Number(process.env.OPENDUAL_COMPANION_PORT ?? DEFAULT_COMPANION_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("OPENDUAL_COMPANION_PORT must be a TCP port.");

const companion = await startCompanion({
  dataDir: resolve(process.env.OPENDUAL_COMPANION_DIR ?? ".opendual-companion"),
  port,
  host: async () => hostClient(host.port, readToken(host.dataDir), "Could not reach the local host. Start it with pnpm host."),
});
console.log(`OpenDual companion is listening on port ${companion.port}.`);
console.log(companion.urls.length ? `Phones can reach it at ${companion.urls.join(", ")}` : "No local network or tailnet address found.");
console.log("Commands: pair, devices, revoke <id>, quit\n");

const rl = createInterface({ input: stdin, output: stdout });
rl.on("close", () => void companion.close().then(() => process.exit(0)));
for await (const line of rl) {
  const [command, argument] = line.trim().split(/\s+/);
  try {
    if (command === "pair") {
      const offer = companion.pair();
      console.log(`\n${terminalQr(offer.qr)}\n`);
      console.log(`Scan with the OpenDual app. The code works once, until ${new Date(offer.expiresAt).toLocaleTimeString()}.\n`);
    } else if (command === "devices") {
      const devices = companion.devices();
      if (!devices.length) console.log("No devices.");
      for (const device of devices) console.log(`${device.id}  ${device.status.padEnd(7)}  ${device.name ?? "(waiting for scan)"}`);
    } else if (command === "revoke" && argument) {
      console.log(companion.revoke(argument) ? "Removed." : "No such device.");
    } else if (command === "quit") {
      rl.close();
    } else if (command) {
      console.log("Commands: pair, devices, revoke <id>, quit");
    }
  } catch (error) {
    console.log(error instanceof Error ? error.message : "That did not work.");
  }
}
