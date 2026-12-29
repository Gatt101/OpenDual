// The owner's Dual: one identity, its areas, and bots that share its voice but not each other's work or access.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { say, scriptedProvider } from "@opendual/core/providers/scripted";
import {
  byArea, conversationsSchema, counterpartProfileSchema, counterpartProfilesSchema, dualStateSchema, professionsSchema, promptPreviewSchema,
  runSchema, workspaceStatusSchema, type SetupDual,
} from "@opendual/protocol";
import { afterEach, expect, it } from "vitest";
import type { ZodType } from "zod";
import { readToken } from "../src/config.ts";
import { counterpartTemplates } from "../src/counterpart-templates.ts";
import { startHost, type OpenDualHost } from "../src/host.ts";
import { jobTemplates, professions } from "../src/jobs.ts";

const hosts: OpenDualHost[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});

async function start(provider = scriptedProvider([])) {
  const dataDir = await mkdtemp(join(tmpdir(), "opendual-dual-"));
  dirs.push(dataDir);
  const host = await startHost({ allowRealApps: false, provider, dataDir, port: 0 });
  hosts.push(host);
  async function raw(path: string, body?: object, method = body ? "POST" : "GET") {
    const response = await fetch(host.url + path, {
      method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(6000),
      headers: { Authorization: `Bearer ${readToken(dataDir)}`, ...(body && { "Content-Type": "application/json" }) },
    });
    return { status: response.status, data: await response.json() as unknown };
  }
  async function json<T>(path: string, schema: ZodType<T>, body?: object, method?: string): Promise<T> {
    const { status, data } = await raw(path, body, method);
    expect(status, JSON.stringify(data)).toBeLessThan(300);
    return schema.parse(data);
  }
  const prompt = async (id: string) => (await json(`/v1/counterparts/${id}/prompt`, promptPreviewSchema)).find(({ id: section }) => section === "identity")!.text;
  return { raw, json, prompt };
}

const coding = randomUUID(), planning = randomUUID();
const setup = (change: Partial<SetupDual> = {}): SetupDual => ({
  dual: {
    profession: "senior-engineer", title: "Senior engineer", standards: "Correct before clever.", never: "Push to main.",
    voice: { tone: 90, detail: 10, initiative: 50 }, areas: [{ id: coding, name: "Coding" }, { id: planning, name: "Planning" }],
  },
  bots: [{ id: randomUUID(), templateId: "code-reviewer", areaId: coding }, { id: randomUUID(), templateId: "status-reporter", areaId: planning }],
  ...change,
});

it("offers professions whose jobs all exist and carry a playbook", async () => {
  const app = await start();
  expect(await app.json("/v1/professions", professionsSchema)).toEqual(professions);
  for (const id of professions.flatMap(({ areas }) => areas.flatMap(({ jobs }) => jobs))) {
    expect(jobTemplates.find((job) => job.id === id)?.playbook, id).toMatch(/Steps:[^]+hand over:[^]+Evidence:[^]+Limits:/);
  }
  expect(new Set(counterpartTemplates.map(({ id }) => id)).size).toBe(counterpartTemplates.length);
});

it("sets up the Dual and its bots together, once, with no access nobody gave", async () => {
  const app = await start();
  expect(await app.json("/v1/dual", dualStateSchema)).toEqual({ dual: null, fresh: true });
  const input = setup();
  const state = await app.json("/v1/dual/setup", dualStateSchema, input);
  expect(state).toEqual({ dual: { ...input.dual, revision: 1 }, fresh: false });
  expect(await app.json("/v1/dual/setup", dualStateSchema, input)).toEqual(state); // a lost answer, asked again
  expect((await app.raw("/v1/dual/setup", setup())).status).toBe(409);
  const bots = (await app.json("/v1/counterparts", counterpartProfilesSchema)).slice(1);
  expect(bots.map(({ name, areaId }) => [name, areaId])).toEqual([["Code reviewer", coding], ["Status reporter", planning]]);
  for (const bot of bots) {
    expect(bot).not.toHaveProperty("workspace");
    expect(bot).not.toHaveProperty("web");
    expect(await app.json(`/v1/conversations?counterpartId=${bot.id}`, conversationsSchema)).toHaveLength(1);
  }
});

it("refuses a repeated setup whose access changed, instead of keeping the old access quietly", async () => {
  const app = await start();
  const { path: root } = await app.json("/v1/workspace", workspaceStatusSchema);
  const input = setup();
  input.bots[0]!.workspace = { root: root!, access: "write" };
  await app.json("/v1/dual/setup", dualStateSchema, input);
  await app.json("/v1/dual/setup", dualStateSchema, input);
  for (const change of [{ workspace: null }, { web: true }, { templateId: "test-writer" }]) {
    expect((await app.raw("/v1/dual/setup", { ...input, bots: [{ ...input.bots[0]!, ...change }, input.bots[1]!] })).status).toBe(409);
  }
});

it("keeps a bot's instructions empty when the owner cleared them", async () => {
  const app = await start();
  const id = randomUUID();
  const { version } = counterpartTemplates.find((item) => item.id === "code-reviewer")!;
  const made = await app.json("/v1/counterparts", counterpartProfileSchema, { id, templateId: "code-reviewer", templateVersion: version, name: "Reviewer", style: "", playbook: "" });
  expect(made).toMatchObject({ style: "", playbook: "" });
  expect(await app.prompt(id)).not.toContain("Never say tests pass");
});

it("saves nothing when one bot in the setup is wrong", async () => {
  const app = await start();
  const bot = { id: randomUUID(), templateId: "code-reviewer", areaId: coding };
  expect((await app.raw("/v1/dual/setup", setup({ bots: [bot, { ...bot, id: randomUUID(), areaId: randomUUID() }] }))).status).toBe(400);
  expect((await app.raw("/v1/dual/setup", setup({ bots: [bot, { ...bot, id: randomUUID(), templateId: "wizard" }] }))).status).toBe(404);
  expect((await app.raw("/v1/dual/setup", setup({ bots: [{ ...bot, workspace: { root: tmpdir(), access: "write" } }] }))).status).toBe(400);
  expect((await app.raw("/v1/dual/setup", { ...setup(), bots: [{ ...bot, apps: [] }] })).status).toBe(400);
  expect(await app.json("/v1/dual", dualStateSchema)).toEqual({ dual: null, fresh: true });
  expect(await app.json("/v1/counterparts", counterpartProfilesSchema)).toHaveLength(1);
});

it("gives every bot the Dual's standards and voice, and only its own job and folder", async () => {
  const provider = scriptedProvider([say("Ready.")]);
  const app = await start(provider);
  const { path: root } = await app.json("/v1/workspace", workspaceStatusSchema);
  const input = setup();
  input.bots[0]!.workspace = { root: root!, access: "write" };
  await app.json("/v1/dual/setup", dualStateSchema, input);
  const [reviewer, reporter] = input.bots.map(({ id }) => id) as [string, string];
  for (const id of [reviewer, reporter]) {
    expect(await app.prompt(id)).toContain("Correct before clever.");
    expect(await app.prompt(id)).toContain("Push to main.");
    expect(await app.prompt(id)).toContain("Be direct.");
  }
  expect(await app.prompt(reviewer)).toMatch(/works as Code reviewer in Coding[^]+Never say tests pass/);
  expect(await app.prompt(reporter)).not.toContain("Never say tests pass");
  expect(await app.prompt("c2486a01-9465-4430-a372-265a564698de")).toMatch(/personal assistant[^]+Senior engineer[^]+Coding; Planning/);

  // What the model is really sent, not only the preview.
  const chat = (await app.json(`/v1/conversations?counterpartId=${reporter}`, conversationsSchema))[0]!;
  const run = await app.json("/v1/presence/events", runSchema, {
    presence: { kind: "desktop", name: "Test", can: ["text", "owner"] }, event: { type: "owner.message", conversationId: chat.id, text: "Status?" },
  });
  await expect.poll(async () => (await app.json(`/v1/runs/${run.id}`, runSchema)).status, { timeout: 5000 }).toBe("finished");
  expect(JSON.stringify(provider.requests[0]!.system)).toContain("Correct before clever.");
  expect(provider.requests[0]!.tools.map(({ name }) => name)).not.toContain("read_file");
});

it("changes the Dual for every bot at once, refuses a stale edit, and keeps bots whose area is gone", async () => {
  const app = await start();
  const input = setup();
  const { dual } = await app.json("/v1/dual/setup", dualStateSchema, input);
  const reporter = input.bots[1]!.id;
  const changed = await app.json("/v1/dual", dualStateSchema, { ...dual!, standards: "Say it plainly.", areas: [dual!.areas[0]!] }, "PUT");
  expect(changed.dual!.revision).toBe(2);
  expect(await app.prompt(reporter)).toContain("Say it plainly.");
  expect((await app.raw("/v1/dual", dual!, "PUT")).status).toBe(409);
  const bots = await app.json("/v1/counterparts", counterpartProfilesSchema);
  expect(byArea(bots.slice(1), changed.dual).map(({ area, items }) => [area?.name, items.map(({ name }) => name)]))
    .toEqual([["Coding", ["Code reviewer"]], [undefined, ["Status reporter"]]]);
  const moved = await app.json(`/v1/counterparts/${reporter}`, counterpartProfileSchema, { revision: 1, areaId: coding, playbook: "Keep it to three lines." }, "PUT");
  expect(moved.areaId).toBe(coding);
  expect(await app.prompt(reporter)).toContain("Keep it to three lines.");
  expect((await app.raw(`/v1/counterparts/${reporter}`, { revision: 2, areaId: planning }, "PUT")).status).toBe(400);
});

it("leaves an install without a Dual as it was", async () => {
  const app = await start();
  const template = counterpartTemplates.find(({ id }) => id === "senior-developer")!;
  const id = randomUUID();
  await app.json("/v1/counterparts", counterpartProfileSchema, { id, templateId: template.id, templateVersion: 1, name: "Dev", traits: { tone: 90, detail: 50, initiative: 50 } });
  expect(await app.json("/v1/dual", dualStateSchema)).toEqual({ dual: null, fresh: false });
  expect(await app.prompt(id)).toMatch(/^You are Dev, the owner's Senior Developer\.\nLead with concrete findings[^]+Be direct\./);
  expect((await app.raw("/v1/dual", { ...setup().dual, revision: 0 }, "PUT")).status).toBe(409);
});
