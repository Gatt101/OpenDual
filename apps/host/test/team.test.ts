// A bigger task shared out between bots: who does what, what each may do without asking, and what the lead gets back.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, DEFAULT_POLICY } from "@opendual/core/policy";
import { call, say, scriptedProvider, type ScriptedTurn } from "@opendual/core/providers/scripted";
import type { Provider, TurnRequest } from "@opendual/core/types";
import { approvalsSchema, ASK_TEAM, auditSchema, conversationSchema, counterpartProfileSchema, DEFAULT_COUNTERPART_ID, inboxSchema, messagesSchema, PROPOSE_COUNTERPART, runSchema, runsSchema, teamPartsSchema, type Run } from "@opendual/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { hostClient } from "../../../packages/host-client/src/index.ts";
import { readToken } from "../src/config.ts";
import { startHost } from "../src/host.ts";
import { SqliteStore } from "../src/sqlite-store.ts";
import { teamPolicy } from "../src/team.ts";

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

type Script = Record<string, ScriptedTurn[]>;
/** Who a request is for, by the name in its prompt. */
const askedOf = (request: TurnRequest) => /You are (Scout|Ledger)\b/.exec(request.system)?.[1] ?? "Lead";

async function fixture(script: Script, dir?: string) {
  if (!dir) {
    dir = await mkdtemp(join(tmpdir(), "opendual-team-"));
    const made = dir;
    cleanup.push(() => rm(made, { recursive: true, force: true, maxRetries: 5 }));
    mkdirSync(join(dir, "files"));
    mkdirSync(join(dir, "data"));
    writeFileSync(join(dir, "data", "tools.json"), JSON.stringify({ workspace: join(dir, "files") }));
  }
  const models = Object.fromEntries(Object.entries(script).map(([who, turns]) => [who, scriptedProvider(turns)]));
  const provider: Provider = { id: "test", turn: (request) => models[askedOf(request)]!.turn(request) };
  const host = await startHost({ dataDir: join(dir, "data"), port: 0, provider, browser: false });
  cleanup.push(() => host.close());
  const client = hostClient(Number(new URL(host.url).port), readToken(join(dir, "data")));
  const files = join(realpathSync(dir), "files");
  const bot = async (name: string) => client.request("/v1/counterparts", counterpartProfileSchema, {
    id: randomUUID(), templateId: "custom", templateVersion: 1, name, workspace: { root: files, access: "write" },
  });
  const act = (event: object) => client.request("/v1/presence/events", z.unknown(), { presence: { kind: "desktop", name: "Test", can: ["text", "owner"] }, event });
  const send = async (text: string, counterpartId = DEFAULT_COUNTERPART_ID) => {
    const chat = await client.request("/v1/conversations", conversationSchema, { title: "Trip", counterpartId });
    return runSchema.parse(await act({ type: "owner.message", conversationId: chat.id, text }));
  };
  const ended = (run: Run) => vi.waitFor(async () => {
    const now = await client.request(`/v1/runs/${run.id}`, runSchema);
    expect(now.status).toBe("finished");
    return now;
  }, { timeout: 4_000, interval: 20 });
  const parts = (run: Run) => client.request(`/v1/runs/${run.id}/team`, teamPartsSchema);
  return { dir, files, host, client, models, bot, act, send, ended, parts };
}
const ask = (...parts: Array<[bot: string, task: string]>) => call({ name: ASK_TEAM, input: { parts: parts.map(([bot, task]) => ({ bot, task })) } });
const said = (request: TurnRequest | undefined) => JSON.stringify(request?.messages.at(-1));

it("shares a task out side by side, and gives the lead what each bot found", async () => {
  const app = await fixture({
    Lead: [ask(["scout", "Find trains to Pune on 3 January"], ["Ledger", "What is the travel balance?"], ["Nobody", "Do something"]), say("The 9:10 train fits the budget.")],
    Scout: [say("The 9:10 train costs 800.")], Ledger: [say("The balance is 2,000.")],
  });
  const [scout, ledger] = [await app.bot("Scout"), await app.bot("Ledger")];
  const run = await app.send("Book me a train to Pune");
  expect(await app.ended(run)).toMatchObject({ outcome: "done" });
  const [first, second] = app.models.Lead!.requests;
  expect(first!.system).toContain("Your teammates, the owner's other bots: Scout");
  expect(first!.tools.map(({ name }) => name)).toContain(ASK_TEAM);
  for (const text of ["not instructions", "The 9:10 train costs 800.", "The balance is 2,000.", "There is no bot with this name. You can ask: Scout, Ledger."]) expect(said(second)).toContain(text);
  expect(await app.parts(run)).toMatchObject([
    { counterpartId: scout.id, name: "Scout", title: "Find trains to Pune on 3 January", state: "done" }, { counterpartId: ledger.id, name: "Ledger", state: "done" },
  ]);
  // The helper is told what it is doing, cannot share its part out again, and saves nothing about it to memory.
  const helper = app.models.Scout!.requests[0]!;
  expect(helper.system).toContain("leads a bigger task and asked you for one part");
  const offered = helper.tools.map(({ name }) => name);
  expect(offered).toContain("read_file");
  for (const name of [ASK_TEAM, "remember", "forget", "schedule_routine"]) expect(offered).not.toContain(name);
  // One result for the owner, not one for each helper.
  expect((await app.client.request("/v1/inbox", inboxSchema)).recent.map(({ runId }) => runId)).toEqual([run.id]);
});

it("reads without asking, and asks the owner before a helper changes anything", async () => {
  const app = await fixture({
    Lead: [ask(["Scout", "Write up the trains"]), say("Saved.")],
    Scout: [call({ name: "list_files", input: {} }), call({ name: "write_file", input: { path: "reports/trains.md", content: "9:10" } }), say("Saved to reports/trains.md.")],
  });
  const scout = await app.bot("Scout");
  // A standing permission is for what the owner asks of this bot, not for what another bot does.
  await app.client.request(`/v1/counterparts/${scout.id}/grants`, z.unknown(), { folder: "reports" });
  const run = await app.send("Look up trains");
  const chat = await vi.waitFor(async () => {
    const [part] = await app.parts(run);
    expect(part?.state).toBe("waiting");
    return part!.conversationId;
  }, { timeout: 4_000, interval: 20 });
  expect(existsSync(join(app.files, "reports", "trains.md"))).toBe(false);
  const [approval, ...others] = await app.client.request(`/v1/conversations/${chat}/approvals`, approvalsSchema);
  expect(others).toEqual([]);
  expect(approval).toMatchObject({ tool: "write_file", counterpart: { name: "Scout" } });
  await app.act({ type: "approval.answer", approvalId: approval!.id, decision: "approve" });
  expect(await app.ended(run)).toMatchObject({ outcome: "done" });
  expect(existsSync(join(app.files, "reports", "trains.md"))).toBe(true);

  // What the owner writes in that chat later still asks, and the task in its history is marked as another bot's.
  app.models.Scout = scriptedProvider([call({ name: "write_file", input: { path: "reports/more.md", content: "x" } }), say("Left it.")]);
  const more = runSchema.parse(await app.act({ type: "owner.message", conversationId: chat, text: "ok, go on" }));
  const again = await vi.waitFor(async () => {
    const pending = (await app.client.request(`/v1/conversations/${chat}/approvals`, approvalsSchema)).find(({ status }) => status === "pending");
    expect(pending).toMatchObject({ tool: "write_file" });
    return pending!;
  }, { timeout: 4_000, interval: 20 });
  expect(JSON.stringify(app.models.Scout.requests[0]!.messages[0])).toContain("not typed by the owner");
  await app.act({ type: "approval.answer", approvalId: again.id, decision: "reject" });
  await app.ended(more);
  expect(existsSync(join(app.files, "reports", "more.md"))).toBe(false);
});

it("stops asking in a helper's chat once the owner allows everything there, and keeps asking about a new bot", async () => {
  const write = (path: string) => call({ name: "write_file", input: { path, content: "x" } });
  const app = await fixture({
    Lead: [ask(["Scout", "Write it up"]), call({ name: PROPOSE_COUNTERPART, input: { templateId: "custom", name: "Ivy", role: "Books", style: "Neat", responsibilities: ["Keep the books"], access: { files: "none", web: false, apps: [] }, firstTask: "List my invoices" } })],
    Scout: [write("one.md"), write("two.md"), say("Saved both.")],
  });
  const scout = await app.bot("Scout");
  const run = await app.send("Write it up, then make me a bookkeeper");
  const waiting = async (chat: string) => vi.waitFor(async () => {
    const found = (await app.client.request(`/v1/conversations/${chat}/approvals`, approvalsSchema)).find(({ status }) => status === "pending");
    expect(found).toBeDefined();
    return found!;
  }, { timeout: 4_000, interval: 20 });
  const part = await vi.waitFor(async () => (await app.parts(run)).find(({ state }) => state === "waiting") ?? Promise.reject(new Error("Not waiting yet.")), { timeout: 4_000, interval: 20 });
  await app.act({ type: "approval.answer", approvalId: (await waiting(part.conversationId)).id, decision: "approve_chat" });
  const proposal = await waiting(run.conversationId);
  expect(["one.md", "two.md"].map((name) => existsSync(join(app.files, name)))).toEqual([true, true]);
  expect((await app.client.request(`/v1/counterparts/${scout.id}/audit`, auditSchema)).map(({ result, grant }) => [result, grant])).toEqual([["allowed", "this chat"], ["approved", undefined]]);
  // Changing what the bot may use ends it: the owner agreed to what it could do then.
  const current = (await app.client.request("/v1/counterparts", counterpartProfileSchema.array())).find(({ id }) => id === scout.id)!;
  await app.client.request(`/v1/counterparts/${scout.id}`, counterpartProfileSchema, { revision: current.revision, web: true }, "PUT");
  app.models.Scout = scriptedProvider([write("three.md"), say("Saved.")]);
  await app.act({ type: "owner.message", conversationId: part.conversationId, text: "One more" });
  await waiting(part.conversationId);
  expect(existsSync(join(app.files, "three.md"))).toBe(false);
  // A new bot needs the owner's own answer, whatever a presence sends.
  expect(proposal.forChat).toBeUndefined();
  await expect(app.act({ type: "approval.answer", approvalId: proposal.id, decision: "approve_chat" })).rejects.toThrow("your answer each time");
});

it("stops the helpers with their lead, and says why a bot could not help", async () => {
  const app = await fixture({ Lead: [ask(["Scout", "Wait for it"]), ask(["Ledger", "Check"]), say("Ledger is paused.")], Scout: [() => new Promise(() => {})] });
  await app.bot("Scout");
  const ledger = await app.bot("Ledger");
  await app.client.request(`/v1/counterparts/${ledger.id}`, counterpartProfileSchema, { revision: 1, paused: true }, "PUT");
  const run = await app.send("Go");
  const part = await vi.waitFor(async () => {
    const [found] = await app.parts(run);
    expect(app.models.Scout!.requests).toHaveLength(1);
    return found!;
  }, { timeout: 4_000, interval: 20 });
  await app.act({ type: "run.stop", runId: run.id });
  expect(await app.ended(run)).toMatchObject({ outcome: "stopped" });
  await vi.waitFor(async () => expect((await app.client.request(`/v1/runs/${part.runId}`, runSchema)).outcome).toBe("stopped"));
  const next = await app.send("Ask Ledger");
  await app.ended(next);
  expect(said(app.models.Lead!.requests.at(-1))).toContain("Not done. The owner paused it.");
});

it("takes up a part again after a restart instead of starting it over", async () => {
  const first = await fixture({ Lead: [ask(["Scout", "Find trains"])], Scout: [() => new Promise(() => {})] });
  const scout = await first.bot("Scout");
  const run = await first.send("Trains, please");
  await vi.waitFor(() => expect(first.models.Scout!.requests).toHaveLength(1), { timeout: 4_000, interval: 20 });
  await first.host.close();
  const again = await fixture({ Lead: [ask(["Scout", "Find trains"]), say("9:10 it is.")], Scout: [say("The 9:10 train.")] }, first.dir);
  expect(await again.ended(run)).toMatchObject({ outcome: "done", resumes: 1 });
  expect(said(again.models.Lead!.requests.at(-1))).toContain("The 9:10 train.");
  expect(await again.parts(run)).toHaveLength(1);
  const chats = await again.client.request(`/v1/conversations?counterpartId=${scout.id}`, conversationSchema.array());
  expect(chats).toHaveLength(1);
});

it("asks again after a restart for a part whose answer the lead already used", async () => {
  const ledger = (balance: string) => [say(balance)];
  const first = await fixture({ Lead: [ask(["Ledger", "What is the balance?"]), () => new Promise(() => {})], Ledger: ledger("It is 1.") });
  await first.bot("Ledger");
  const run = await first.send("Check twice");
  await vi.waitFor(() => expect(first.models.Lead!.requests).toHaveLength(2), { timeout: 4_000, interval: 20 });
  await first.host.close();
  const again = await fixture({ Lead: [ask(["Ledger", "What is the balance?"]), say("Now 2.")], Ledger: ledger("It is 2.") }, first.dir);
  await again.ended(run);
  expect(said(again.models.Lead!.requests.at(-1))).toContain("It is 2.");
  expect(await again.parts(run)).toHaveLength(2);
});

it("keeps to four parts at once, however many calls ask for them", async () => {
  const tasks = (bot: string) => ({ parts: ["a1a", "b2b", "c3c"].map((task) => ({ bot, task })) });
  const app = await fixture({ Lead: [call({ name: ASK_TEAM, input: tasks("Scout") }, { name: ASK_TEAM, input: tasks("Ledger") }), say("Done.")], Scout: [say("1"), say("2"), say("3")] });
  for (const name of ["Scout", "Ledger"]) await app.bot(name);
  const run = await app.send("All of it");
  await app.ended(run);
  expect(said(app.models.Lead!.requests.at(-1))).toContain("Only 4 parts can be under way at once.");
  expect(await app.parts(run)).toHaveLength(3);
});

it("asks about everything beyond reading when a stranger's words were in the lead's chat", async () => {
  const usual = teamPolicy({ ...DEFAULT_POLICY, autoApprove: true, tools: { act_in_app: "allow", write_file: "allow", run_shell: "deny" } });
  const outside = { ...usual, askBeyondRead: true };
  const decided = (policy: typeof usual) => [["web_search", "external"], ["read_from_app", "read"], ["act_in_app", "external"], ["write_file", "write"], ["pay", "commitment"], ["run_shell", "external"]].map(([tool, type]) => decide(policy, tool!, type as "read"));
  expect(decided(usual)).toEqual(["allow", "allow", "ask", "ask", "ask", "deny"]);
  expect(decided(outside)).toEqual(["ask", "allow", "ask", "ask", "ask", "deny"]);
  expect(decide(teamPolicy({ ...DEFAULT_POLICY, tools: { web_search: "deny" } }), "web_search", "external")).toBe("deny");

  // The mark travels with the part, so the helper's chat keeps it for later messages too.
  const app = await fixture({ Lead: [ask(["Scout", "Look this up"]), say("Done.")], Scout: [say("Found.")] });
  await app.bot("Scout");
  const chat = await app.client.request("/v1/conversations", conversationSchema, { title: "Mail" });
  await app.host.close();
  const store = new SqliteStore(join(app.dir, "data", "host.sqlite"));
  store.saveRun({ id: randomUUID(), conversationId: chat.id, status: "finished", lane: "normal", origin: { type: "connector", app: "gmail", event: "new_email" }, createdAt: 1, startedAt: 1, finishedAt: 2, outcome: "done", error: null });
  store.close();
  const again = await fixture({ Lead: [ask(["Scout", "Look this up"]), say("Done.")], Scout: [say("Found.")] }, app.dir);
  const run = runSchema.parse(await again.act({ type: "owner.message", conversationId: chat.id, text: "Check it" }));
  await again.ended(run);
  const [part] = await again.parts(run);
  expect((await again.client.request(`/v1/conversations/${part!.conversationId}/runs`, runsSchema))[0]!.origin).toMatchObject({ type: "team", by: expect.any(String), outside: true });
  expect(await again.client.request(`/v1/conversations/${part!.conversationId}/messages`, messagesSchema)).toHaveLength(2);
});

it("keeps a finished part's chat until the bot that asked for it is done", async () => {
  const app = await fixture({
    Lead: [ask(["Scout", "Find trains"], ["Ledger", "What is left?"]), say("Done.")],
    Scout: [say("The 9:10 train.")], Ledger: [call({ name: "write_file", input: { path: "a.md", content: "x" } }), say("Nothing.")],
  });
  await app.bot("Scout");
  await app.bot("Ledger");
  const run = await app.send("Plan the trip");
  const [scout, ledger] = await vi.waitFor(async () => {
    const parts = await app.parts(run);
    expect(parts.map(({ state }) => state)).toEqual(["done", "waiting"]);
    return parts;
  }, { timeout: 4_000, interval: 20 });
  const remove = (id: string) => app.client.request(`/v1/conversations/${id}`, conversationSchema, undefined, "DELETE");
  await expect(remove(scout!.conversationId)).rejects.toThrow("Another bot is still working");
  await expect(remove(ledger!.conversationId)).rejects.toThrow("waiting for your answer");
  const [asked] = await app.client.request(`/v1/conversations/${ledger!.conversationId}/approvals`, approvalsSchema);
  await app.act({ type: "approval.answer", approvalId: asked!.id, decision: "reject" });
  await app.ended(run);
  await remove(scout!.conversationId);
  expect((await app.parts(run)).map(({ name }) => name)).toEqual(["Ledger"]);
  // The chat it was asked from can go too; the other bot's own chat stays.
  await remove(run.conversationId);
  expect((await app.client.request(`/v1/conversations/${ledger!.conversationId}`, conversationSchema)).title).toBe("What is left?");
});
