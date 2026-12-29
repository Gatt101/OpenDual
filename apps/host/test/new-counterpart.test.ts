// Creating a Dual from chat: the proposal, the owner's answer, and what exists afterwards.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import { defineTool } from "@opendual/core/tools";
import {
  approvalSchema, approvalsSchema, conversationSchema, conversationsSchema, counterpartProfileSchema, counterpartProfilesSchema, counterpartProposalSchema, DEFAULT_COUNTERPART_ID, dualStateSchema,
  routineOverviewSchema, routineSchema, runSchema, workspaceStatusSchema, type Approval,
} from "@opendual/protocol";
import { afterEach, expect, it } from "vitest";
import { z, type ZodType } from "zod";
import { readToken } from "../src/config.ts";
import { startHost, type HostOptions, type OpenDualHost } from "../src/host.ts";
import { MAX_COUNTERPARTS } from "../src/new-counterpart.ts";
import { SqliteStore } from "../src/sqlite-store.ts";

const hosts: OpenDualHost[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});

const proposal = {
  templateId: "custom", name: "Invoice Tracker", role: "Invoice tracker", style: "Lead with what is due.",
  responsibilities: ["Find invoices in email"], access: { files: "write", web: true, apps: ["gmail"] },
  routines: [{ name: "Weekly list", cron: "0 9 * * 1", prompt: "List unpaid invoices." }], firstTask: "Find my unpaid invoices.",
};
const propose = (change: object = {}) => call({ name: "propose_counterpart", input: { ...proposal, ...change } });
const presence = { kind: "desktop", name: "Test", can: ["text", "owner"] };

async function start(provider: ReturnType<typeof scriptedProvider>, options: Partial<HostOptions> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "opendual-new-"));
  dirs.push(dataDir);
  const host = await startHost({ allowRealApps: false, ...options, provider, dataDir, port: 0 });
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
  const chat = (body: object = { title: "Chat" }) => json("/v1/conversations", conversationSchema, body);
  const send = (conversationId: string, text = "make me a Dual that tracks my invoices") =>
    json("/v1/presence/events", runSchema, { presence, event: { type: "owner.message", conversationId, text } });
  const finished = (id: string) => expect.poll(async () => (await json(`/v1/runs/${id}`, runSchema)).status, { timeout: 5000 }).toBe("finished");
  async function pending(conversationId: string): Promise<Approval> {
    let found: Approval | undefined;
    await expect.poll(async () => found = (await json(`/v1/conversations/${conversationId}/approvals`, approvalsSchema)).find(({ status }) => status === "pending"), { timeout: 5000 }).toBeDefined();
    return found!;
  }
  const answer = (approvalId: string, decision: string, counterpart?: object) =>
    raw("/v1/presence/events", { presence, event: { type: "approval.answer", approvalId, decision, ...(counterpart && { counterpart }) } });
  const duals = async () => (await json("/v1/counterparts", counterpartProfilesSchema)).filter(({ id }) => id !== DEFAULT_COUNTERPART_ID);
  return { raw, json, chat, send, finished, pending, answer, duals };
}

/** The text a tool gave the model in its latest request. */
const toolResult = (provider: ReturnType<typeof scriptedProvider>) => JSON.stringify(provider.requests.at(-1)!.messages.at(-1));
const offered = (provider: ReturnType<typeof scriptedProvider>, index: number) => provider.requests[index]!.tools.map(({ name }) => name);

it("creates the Dual with the owner's name and only the access they ticked, its automations paused", async () => {
  const provider = scriptedProvider([propose(), say("It is in your sidebar.")]);
  const app = await start(provider);
  const { path: root } = await app.json("/v1/workspace", workspaceStatusSchema);
  const chat = await app.chat();
  const run = await app.send(chat.id);
  const asked = await app.pending(chat.id);
  expect(asked).toMatchObject({ tool: "propose_counterpart", input: { name: "Invoice Tracker" } });
  expect(await app.duals()).toEqual([]);

  const choice = { name: "Ivy", role: "Bookkeeper", workspace: { root, access: "write" } };
  const { status, data } = await app.answer(asked.id, "approve", choice);
  expect(status).toBe(200);
  expect(approvalSchema.parse(data)).toMatchObject({ status: "approved", choice });
  await app.finished(run.id);

  const [dual, ...rest] = await app.duals();
  expect(rest).toEqual([]);
  expect(dual).toMatchObject({ ...choice, id: asked.id, style: proposal.style, responsibilities: proposal.responsibilities, status: "active" });
  // Suggested, not ticked.
  expect(dual!.web).toBeUndefined();
  expect(dual!.apps).toBeUndefined();
  const [first] = await app.json(`/v1/conversations?counterpartId=${asked.id}`, conversationsSchema);
  expect(await app.json("/v1/routines", routineOverviewSchema)).toMatchObject([{ routine: { name: "Weekly list", enabled: false, conversationId: first!.id } }]);
  expect(toolResult(provider)).toContain("Created Ivy (Bookkeeper)");
  expect(toolResult(provider)).toContain("project folder");
  expect((await app.answer(asked.id, "approve", choice)).status).toBe(409);
});

it("refuses text the owner could not see on the card", async () => {
  const hidden = [String.fromCodePoint(0x202e), String.fromCodePoint(0xe0041), String.fromCodePoint(0x200b)];
  const provider = scriptedProvider([...hidden.map((mark) => propose({ responsibilities: [`Find invoices${mark}`] })), say("Sorry.")]);
  const app = await start(provider);
  const chat = await app.chat();
  await app.finished((await app.send(chat.id)).id);
  expect(toolResult(provider)).toContain("invisible characters");
  expect(await app.json(`/v1/conversations/${chat.id}/approvals`, approvalsSchema)).toEqual([]);
  const seen = { ...proposal, style: "Brief.\nClear \u{1F469}\u200d\u{1F4BB}" };
  expect(counterpartProposalSchema.safeParse(seen).success).toBe(true);
});

it("creates the Dual and records the answer together or not at all", () => {
  const store = new SqliteStore(":memory:");
  try {
    expect(() => store.transaction(() => {
      store.transaction(() => store.createConversation({ id: randomUUID(), title: "Inner", createdAt: 1 }));
      throw new Error("The answer could not be saved.");
    })).toThrow("could not be saved");
    expect(store.listConversations()).toEqual([]);
  } finally {
    store.close();
  }
});

it("creates nothing when the owner declines", async () => {
  const provider = scriptedProvider([propose(), say("No problem.")]);
  const app = await start(provider);
  const chat = await app.chat();
  const run = await app.send(chat.id);
  expect((await app.answer((await app.pending(chat.id)).id, "reject")).status).toBe(200);
  await app.finished(run.id);
  expect(await app.duals()).toEqual([]);
  expect(toolResult(provider)).toContain("The owner was asked and declined");
});

it("gives no access when the answer carries no choice, as from a phone", async () => {
  const app = await start(scriptedProvider([propose(), say("Done.")]));
  const chat = await app.chat();
  const run = await app.send(chat.id);
  const { id } = await app.pending(chat.id);
  expect((await app.answer(id, "approve")).status).toBe(200);
  await app.finished(run.id);
  const dual = await app.json(`/v1/counterparts/${id}`, counterpartProfileSchema);
  expect(dual).toMatchObject({ name: "Invoice Tracker", role: "Invoice tracker" });
  for (const key of ["workspace", "web", "apps", "servers"]) expect(dual).not.toHaveProperty(key);
});

it("keeps the card open when the choice cannot be used", async () => {
  const app = await start(scriptedProvider([propose(), say("Done.")]));
  const chat = await app.chat();
  const run = await app.send(chat.id);
  const { id } = await app.pending(chat.id);
  expect((await app.answer(id, "approve", { name: "Ivy", role: "Books", workspace: { root: "/elsewhere", access: "write" } })).status).toBe(400);
  expect(await app.duals()).toEqual([]);
  expect((await app.pending(chat.id)).id).toBe(id);
  expect((await app.answer(id, "approve", { name: "Ivy", role: "Books" })).status).toBe(200);
  await app.finished(run.id);
  expect(await app.duals()).toHaveLength(1);
});

it("offers the Dual that already has the role, archived or not, before making another", async () => {
  const provider = scriptedProvider([propose(), say("Ada does that."), propose(), say("Ada is archived."), propose({ newAnyway: true }), say("Done.")]);
  const app = await start(provider);
  const id = randomUUID();
  const ada = { id, templateId: "custom", templateVersion: 1, name: "Ada", role: "invoice Tracker" };
  await app.json("/v1/counterparts", z.unknown(), ada);
  const chat = await app.chat();
  await app.finished((await app.send(chat.id)).id);
  expect(toolResult(provider)).toContain("Ada already has this role");
  await app.json(`/v1/counterparts/${id}`, z.unknown(), { revision: 1, status: "archived" }, "PUT");
  await app.finished((await app.send(chat.id)).id);
  expect(toolResult(provider)).toContain("chooses Restore");
  expect(await app.json(`/v1/conversations/${chat.id}/approvals`, approvalsSchema)).toEqual([]);
  const run = await app.send(chat.id);
  await app.answer((await app.pending(chat.id)).id, "approve");
  await app.finished(run.id);
  expect(await app.duals()).toHaveLength(2);
});

it("stops at the most Duals an install can have, however one is added", async () => {
  const provider = scriptedProvider([propose(), say("You have the most allowed.")]);
  const app = await start(provider);
  const make = () => ({ id: randomUUID(), templateId: "custom", templateVersion: 1, name: "Helper", role: "Helper" });
  const first = make();
  await app.json("/v1/counterparts", z.unknown(), first);
  await app.json(`/v1/counterparts/${first.id}`, z.unknown(), { revision: 1, status: "archived" }, "PUT");
  for (let count = 0; count < MAX_COUNTERPARTS; count++) await app.json("/v1/counterparts", z.unknown(), make());
  expect((await app.raw("/v1/counterparts", make())).status).toBe(409);
  expect((await app.raw(`/v1/counterparts/${first.id}`, { revision: 2, status: "active" }, "PUT")).status).toBe(409);
  const chat = await app.chat();
  await app.finished((await app.send(chat.id)).id);
  expect(toolResult(provider)).toContain("the most allowed");
  expect(await app.json(`/v1/conversations/${chat.id}/approvals`, approvalsSchema)).toEqual([]);
});

it("lists the other Duals, and gives none of this to counterparts or to work the owner did not just ask for", async () => {
  const list = call({ name: "list_counterparts", input: {} });
  const provider = scriptedProvider([list, say("Ada does."), say("Hi."), say("Report.")]);
  const app = await start(provider);
  const id = randomUUID();
  await app.json("/v1/counterparts", z.unknown(), { id, templateId: "custom", templateVersion: 1, name: "Ada", role: "Books", web: true });
  const chat = await app.chat();
  await app.finished((await app.send(chat.id, "who does my books?")).id);
  expect(offered(provider, 0)).toEqual(expect.arrayContaining(["list_counterparts", "propose_counterpart", "connect_app"]));
  expect(toolResult(provider)).toContain("Ada");
  expect(toolResult(provider)).toContain("the web");

  await app.finished((await app.send((await app.chat({ counterpartId: id })).id, "hi")).id);
  for (const name of ["list_counterparts", "propose_counterpart"]) expect(offered(provider, 2)).not.toContain(name);

  const routine = await app.json(`/v1/conversations/${chat.id}/routines`, routineSchema, { cron: "0 7 1 1 *", timeZone: "UTC", prompt: "Report.", actions: true });
  await app.json(`/v1/routines/${routine.id}/run`, z.unknown(), {});
  await expect.poll(() => provider.requests.length, { timeout: 5000 }).toBe(4);
  expect(offered(provider, 3)).toContain("schedule_routine");
  for (const name of ["propose_counterpart", "connect_app"]) expect(offered(provider, 3)).not.toContain(name);
});

it("refuses a counterpart choice on any other approval", async () => {
  const ask = defineTool({ name: "pay", description: "Pays.", actionClass: "external", alwaysAsk: "owner", input: z.object({}), run: () => "Paid." });
  const app = await start(scriptedProvider([call({ name: "pay", input: {} }), say("Ok.")]), { tools: [ask] });
  const chat = await app.chat();
  const run = await app.send(chat.id);
  const { id } = await app.pending(chat.id);
  expect((await app.answer(id, "approve", { name: "Ivy", role: "Books" })).status).toBe(400);
  expect((await app.answer(id, "reject")).status).toBe(200);
  await app.finished(run.id);
});

it("sends the model a schema without Unicode patterns", async () => {
  const provider = scriptedProvider([say("Hi.")]);
  const app = await start(provider);
  await app.finished((await app.send((await app.chat()).id, "hi")).id);
  const spec = provider.requests[0]!.tools.find(({ name }) => name === "propose_counterpart")!;
  expect(JSON.stringify(spec.input_schema)).not.toContain('"pattern"');
  expect(Object.keys(spec.input_schema.properties as object)).toContain("responsibilities");
});

it("sends back a proposal for an area the owner does not have, instead of dropping it", async () => {
  const provider = scriptedProvider([propose({ area: "Coding" }), say("Not yet."), propose({ area: "Codng" }), say("No such area."), propose({ area: "coding" }), say("Done.")]);
  const app = await start(provider);
  const chat = await app.chat();
  await app.finished((await app.send(chat.id)).id);
  expect(toolResult(provider)).toContain("no areas yet");

  const coding = randomUUID();
  await app.json("/v1/dual/setup", dualStateSchema, {
    dual: { profession: "senior-engineer", title: "Senior engineer", standards: "", never: "", voice: { tone: 50, detail: 50, initiative: 50 }, areas: [{ id: coding, name: "Coding" }] }, bots: [],
  });
  await app.finished((await app.send(chat.id)).id);
  expect(toolResult(provider)).toContain("area must be one of Coding");

  const run = await app.send(chat.id);
  await app.answer((await app.pending(chat.id)).id, "approve");
  await app.finished(run.id);
  expect((await app.duals()).map(({ areaId }) => areaId)).toEqual([coding]);
});
