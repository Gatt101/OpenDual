import { expect, it, vi } from "vitest";
import { thisComputerOnly } from "../src/main/this-computer.ts";
import { channels } from "../src/shared/bridge.ts";

it("never shows or changes this computer's things while a server is in use", () => {
  let server: string | undefined;
  const handle = vi.fn(() => "local");
  const on = (channel: string) => thisComputerOnly(channel, handle, () => server);
  expect(on(channels.mcpServers)()).toBe("local");
  server = "VPS";
  handle.mockClear();
  expect(on(channels.mcpServers)()).toEqual([]);
  expect(on(channels.apps)()).toMatchObject({ connections: [] });
  expect(on(channels.phone)()).toMatchObject({ enabled: false, devices: [] });
  for (const channel of [channels.saveKey, channels.connectApp, channels.pairPhone, channels.chooseFolder]) {
    expect(on(channel)).toThrow("Switch from VPS");
  }
  expect(handle).not.toHaveBeenCalled();
  expect(on(channels.conversation)()).toBe("local"); // what the host serves is the server's already
});
