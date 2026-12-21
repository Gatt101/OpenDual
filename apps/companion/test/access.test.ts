import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serverPhone } from "@opendual/host/admin-socket";
import { afterEach, expect, it } from "vitest";
import { serverAccess, type ServerAccess } from "../src/access.ts";
import { listenAdmin } from "../src/admin.ts";
import { startCompanion } from "../src/companion.ts";

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

it("turns a server's phone access on over Tailscale, pairs, removes, and remembers being off", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "opendual-access-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  let tailnet: string | undefined;
  const asked: string[] = [];
  const open = async (): Promise<ServerAccess> => {
    const access = await serverAccess({
      dataDir, bind: "127.0.0.1", tailnet: () => tailnet,
      // Listens here in the test, whatever address was asked for.
      start: (address) => {
        asked.push(address);
        return startCompanion({ dataDir, port: 0, bind: "127.0.0.1", urls: (port) => [`http://${address}:${port}`], host: async () => { throw new Error("unused"); } });
      },
    });
    cleanup.push(() => access.close());
    return access;
  };
  const socket = process.platform === "win32" ? `\\\\.\\pipe\\opendual-test-${process.pid}` : join(dataDir, "admin.sock");
  const access = await open();
  cleanup.push(await listenAdmin(socket, access));
  const phone = serverPhone(socket);

  // Listening only to itself is not something a phone can use, so it shows as off.
  expect(await phone.state()).toMatchObject({ enabled: false, running: false, urls: [] });
  expect(await phone.enable(true)).toMatchObject({ enabled: true, running: false, error: expect.stringContaining("Tailscale") });
  await expect(phone.pair()).rejects.toThrow();

  tailnet = "100.64.1.2";
  expect(await phone.enable(true)).toMatchObject({ enabled: true, running: true, error: null, urls: [expect.stringContaining("http://100.64.1.2:")] });
  const offer = await phone.pair();
  expect(offer.qr.dark).toHaveLength(offer.qr.size ** 2);
  expect(offer).not.toHaveProperty("link"); // the link itself holds the phone's key
  expect((await phone.state()).devices).toMatchObject([{ id: offer.deviceId, status: "pending" }]);
  await phone.cancelPairing(offer.deviceId);
  expect((await phone.state()).devices).toEqual([]);

  expect(await phone.enable(false)).toMatchObject({ enabled: false, running: false });
  asked.length = 0;
  expect((await open()).state()).toMatchObject({ enabled: false, running: false });
  expect(asked).toEqual([]);
});
