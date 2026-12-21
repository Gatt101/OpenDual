import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";

const stopped = vi.fn();
const fork = vi.fn(() => {
  const child = Object.assign(new EventEmitter(), {
    kill: () => {},
    postMessage: (message: unknown) => {
      if (message === "stop") { stopped(); queueMicrotask(() => child.emit("exit")); }
      else queueMicrotask(() => child.emit("message", { type: "ready", url: "http://127.0.0.1:4100" }));
    },
  });
  return child;
});
vi.mock("electron", () => ({ utilityProcess: { fork }, app: { getVersion: () => "0" } }));
vi.mock("@opendual/host/config", () => ({ readToken: () => "local", LOOPBACK: "127.0.0.1", DEFAULT_PORT: 45432 }));
let run = 1;
const request = vi.fn(async (path: string, _schema?: unknown, body?: object) => {
  if (path !== "/v1/restart") return {};
  const started = `run ${run}`;
  if (body) run += 1;
  return { started };
});
vi.mock("@opendual/host-client", () => ({ hostClient: (port: number) => ({ port, request }) }));
vi.mock("@opendual/host/tools-config", () => ({ loadMcpCredentials: async () => [] }));
const { Supervisor } = await import("../src/main/supervisor.ts");

it("keeps this computer's host running, and its port for the phone, while a server is shown", async () => {
  let server: object | null = null;
  const remote = {
    current: () => server, snapshot: () => server, restore: (value: object | null) => { server = value; },
    open: async () => 5200, close: () => {}, onLost: () => {}, persist: async () => {},
  };
  const host = new Supervisor("dir", "worker", { hostEnvironment: async () => ({}) } as never, false, remote as never);
  await host.client();
  await host.useRemote(() => { server = { name: "VPS", token: "t" }; });
  expect(await host.client()).toMatchObject({ port: 5200 });
  expect(await host.port()).toBe(4100);
  await host.restart(); // the server's host, which answers as a new run; this computer's is left alone
  expect(run).toBe(2);
  expect(stopped).not.toHaveBeenCalled();
  await host.useRemote(() => { server = null; });
  expect(await host.client()).toMatchObject({ port: 4100 });
  expect(fork).toHaveBeenCalledTimes(1);
  expect(stopped).not.toHaveBeenCalled();
  await host.close();
  expect(stopped).toHaveBeenCalledTimes(1);
});
