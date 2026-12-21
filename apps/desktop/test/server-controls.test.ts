import { expect, it, vi } from "vitest";
import { hostService } from "../src/main/service.ts";

vi.mock("electron", () => ({ safeStorage: {} }));

type Args = Parameters<typeof hostService>;
/** This computer's own keys, folder and phone: any use of them while a server is shown fails the test. */
const untouchable = new Proxy({}, { get: (_target, name) => () => { throw new Error(`used this computer's ${String(name)}`); } });

function onServer(request: (path: string, schema: unknown, body: { method: string; args: unknown[] }) => Promise<unknown>) {
  const restarted = vi.fn(async () => {});
  const open = vi.fn(async () => {});
  const supervisor = { remote: { name: "VPS" }, dataDirectory: "nowhere", client: async () => ({ request }), restarted } as unknown as Args[0];
  return { restarted, open, service: hostService(supervisor, untouchable as Args[1], open, untouchable as Args[3]) };
}

it("shows and changes only the server's own things while a server is in use", async () => {
  const phone = { enabled: true, running: true, urls: [], devices: [], error: null };
  const answers: Record<string, unknown> = {
    apps: { key: { source: "stored", available: true }, connections: [] }, connectApp: "https://connect.composio.dev/x",
    mcpServers: [], phone, setPhone: phone, credential: { source: "missing", available: true }, saveKey: { source: "stored", available: true },
  };
  const asked: string[] = [];
  const { service, restarted, open } = onServer(async (path, _schema, { method }) => {
    expect(path).toBe("/v1/control");
    asked.push(method);
    return { value: answers[method], started: "one", restarting: method === "saveKey" };
  });
  expect(await service.apps()).toEqual(answers.apps);
  expect(await service.mcpServers()).toEqual([]);
  expect(await service.phone()).toEqual(phone);
  expect(await service.setPhone(true)).toEqual(phone);
  expect(await service.credential("anthropic")).toEqual(answers.credential);
  await service.connectApp("gmail");
  expect(open).toHaveBeenCalledWith("https://connect.composio.dev/x"); // in this computer's browser
  expect(restarted).not.toHaveBeenCalled();
  await service.saveKey("anthropic", "key");
  expect(restarted).toHaveBeenCalledWith("one");
  expect(asked).toEqual(["apps", "mcpServers", "phone", "setPhone", "credential", "connectApp", "saveKey"]);
});

it("still lists apps on a server from before this, and says to update it", async () => {
  const { service } = onServer(async () => { throw Object.assign(new Error("Not found."), { status: 404 }); });
  expect(await service.apps()).toMatchObject({ key: { source: "missing", available: true }, error: expect.stringContaining("Update OpenDual on the server") });
  await expect(service.mcpServers()).rejects.toThrow("VPS is older than this app");
});
