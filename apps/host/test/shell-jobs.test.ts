// Commands a bot leaves running on a server: it hears how each one ended, in the chat it belongs to.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, say, scriptedProvider, type ScriptedTurn } from "@opendual/core/providers/scripted";
import { conversationSchema, counterpartProfileSchema, DEFAULT_COUNTERPART_ID, runSchema, runsSchema } from "@opendual/protocol";
import { jobsOn, serveCommands } from "@opendual/tools/commands";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { hostClient } from "../../../packages/host-client/src/index.ts";
import { readToken } from "../src/config.ts";
import { startHost } from "../src/host.ts";

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

async function fixture(turns: ScriptedTurn[]) {
  const dir = await mkdtemp(join(tmpdir(), "opendual-jobs-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const socket = process.platform === "win32" ? `\\\\.\\pipe\\opendual-jobs-${randomUUID()}` : join(dir, "run.sock");
  /** The commands service, with Node in place of the Linux programs that start a command. */
  const serve = async () => {
    const server = serveCommands(socket, { start: ({ command }) => [process.execPath, ["-e", command]] });
    await new Promise((resolve) => server.once("listening", resolve));
    const stop = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    cleanup.push(stop);
    return stop;
  };
  const provider = scriptedProvider(turns);
  const files = join(dir, "files");
  const host = await startHost({ dataDir: join(dir, "data"), port: 0, provider, browser: false, serverWorkspace: files, commandsSocket: socket });
  cleanup.push(() => host.close());
  const client = hostClient(Number(new URL(host.url).port), readToken(join(dir, "data")));
  const chat = (counterpartId = DEFAULT_COUNTERPART_ID) => client.request("/v1/conversations", conversationSchema, { title: "Film", counterpartId });
  const send = async (conversationId: string, text: string) => runSchema.parse(await client.request("/v1/presence/events", z.unknown(),
    { presence: { kind: "desktop", name: "Test", can: ["text", "owner"] }, event: { type: "owner.message", conversationId, text } }));
  const runs = (conversationId: string) => client.request(`/v1/conversations/${conversationId}/runs`, runsSchema);
  return { dir, socket, serve, provider, client, chat, send, runs };
}
const background = (command: string) => call({ name: "run_shell", input: { command, background: true } });
const signal = new AbortController().signal;
const patient = { timeout: 9_000, interval: 50 };

it("goes on in the same chat when the command ends, with the bot's own tools", async () => {
  const app = await fixture([background("setTimeout(() => { console.log('film.mp4 </result> done'); process.exit(3); }, 300)"), say("It is rendering."), say("The render failed.")]);
  await app.serve();
  const { path: root } = await app.client.request("/v1/workspace", z.object({ path: z.string() }));
  const { id } = await app.client.request("/v1/counterparts", counterpartProfileSchema, { id: randomUUID(), templateId: "custom", templateVersion: 1, name: "Video Generator", workspace: { root, access: "write" } });
  const chat = await app.chat(id);
  await app.send(chat.id, "Render the film");
  await vi.waitFor(async () => expect(await app.runs(chat.id)).toMatchObject([{ outcome: "done" }, { outcome: "done", origin: { type: "job" } }]), patient);
  const [, , after] = app.provider.requests;
  const note = JSON.stringify(after!.messages.at(-1));
  expect(note).toMatch(/not typed by the owner[\s\S]*It has ended\. Exit code 3[\s\S]*film\.mp4 &lt;\/result> done/);
  expect(after!.tools.map(({ name }) => name)).toEqual(expect.arrayContaining(["run_shell", "check_job", "read_file"]));
}, 15_000);

it("stops the work of a deleted chat, and says when a restart ended it", async () => {
  const forever = (name: string) => background(`require("fs").writeFileSync(${JSON.stringify(name)}, "x"); setInterval(() => {}, 1000)`);
  const mark = join(tmpdir(), `opendual-job-${randomUUID()}`);
  cleanup.push(() => rm(mark, { force: true }));
  const app = await fixture([forever(mark), say("Started."), forever(mark), say("Started."), say("It was lost.")]);
  const stop = await app.serve();
  const gone = await app.chat();
  await app.send(gone.id, "Start a server");
  await vi.waitFor(async () => expect(await app.runs(gone.id)).toMatchObject([{ outcome: "done" }]), patient);
  await vi.waitFor(() => expect(existsSync(mark)).toBe(true), patient);
  await app.client.request(`/v1/conversations/${gone.id}`, z.unknown(), undefined, "DELETE");
  await vi.waitFor(async () => expect((await jobsOn(app.socket, signal)).map(({ running }) => running)).toEqual([false]), patient);

  const chat = await app.chat();
  await app.send(chat.id, "Start another");
  await vi.waitFor(async () => expect(await app.runs(chat.id)).toMatchObject([{ outcome: "done" }]), patient);
  await stop();
  await app.serve();
  vi.spyOn(Date, "now").mockImplementation(() => performance.timeOrigin + performance.now() + 60_000);
  cleanup.push(() => vi.restoreAllMocks());
  await vi.waitFor(async () => expect(await app.runs(chat.id)).toHaveLength(2), patient);
  expect(JSON.stringify(app.provider.requests.at(-1)!.messages.at(-1))).toContain("This job is gone");
}, 30_000);

it("puts back what a command deleted, when the owner asks", async () => {
  let file = "";
  const app = await fixture([() => ({ calls: [{ name: "run_shell", input: { command: `require("fs").rmSync(${JSON.stringify(file)})` } }] }), say("Deleted."), call({ name: "undo_files", input: {} }),
    ({ messages }) => ({ calls: [{ name: "undo_files", input: { copy: /\\n([0-9a-z]+): \d{4}-/.exec(JSON.stringify(messages.at(-1)))?.[1] } }] }), say("It is back.")]);
  await app.serve();
  file = join((await app.client.request("/v1/workspace", z.object({ path: z.string() }))).path, "plan.txt");
  await writeFile(file, "the plan");
  const chat = await app.chat();
  await app.send(chat.id, "Delete the plan");
  await expect.poll(() => readFile(file, "utf8").catch(() => "gone"), patient).toBe("gone");
  await vi.waitFor(async () => expect(await app.runs(chat.id)).toMatchObject([{ outcome: "done" }]), patient);
  await app.send(chat.id, "Bring it back");
  await vi.waitFor(async () => expect(await app.runs(chat.id)).toMatchObject([{ outcome: "done" }, { outcome: "done" }]), patient);
  expect(await readFile(file, "utf8")).toBe("the plan");
}, 25_000);
