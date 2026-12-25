import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const children: EventEmitter[] = [];
const fork = vi.fn(() => {
  const child = Object.assign(new EventEmitter(), {
    kill: () => {},
    postMessage: (message: unknown) => { if (message === "stop") setTimeout(() => child.emit("exit"), 30); },
  });
  children.push(child);
  setTimeout(() => child.emit("message", { type: "ready", port: 4100 }), 5);
  return child;
});
vi.mock("electron", () => ({ utilityProcess: { fork } }));
const { BrowserAccess } = await import("../src/main/browsers.ts");

const dir = mkdtempSync(join(tmpdir(), "opendual-access-"));
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

it("follows every switch in turn, shares only while it runs, and never starts again once the app quits", async () => {
  const tailnet = { state: { address: null, next: null, error: null }, start: vi.fn(), stop: vi.fn() };
  const access = new BrowserAccess({ name: "Browser access", settingsPath: join(dir, "on.json"), worker: "w", workerDir: dir, host: { dataDirectory: dir } as never, smoke: false }, {} as never, tailnet as never);
  // The state also asks the process who is signed in, which this stand-in does not answer.
  vi.spyOn(access, "state").mockResolvedValue({} as never);
  await access.enable(true);
  expect(tailnet.start).toHaveBeenCalledWith(4100);
  await Promise.all([access.enable(false), access.enable(true)]);
  expect(fork).toHaveBeenCalledTimes(2);
  expect(access.port).toBe(4100);
  expect(tailnet.stop).toHaveBeenCalledTimes(1);

  vi.useFakeTimers();
  children.at(-1)!.emit("exit"); // a crash: sharing ends at once, and it would be back in 3 seconds
  expect(tailnet.stop).toHaveBeenCalledTimes(2);
  await access.close();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(fork).toHaveBeenCalledTimes(2);
  expect(access.enabled).toBe(true); // for the next launch
});
