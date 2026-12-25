import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, join } from "node:path";
import { app } from "electron";
import { chatMarkdown } from "../shared/export-chat.ts";
import { DEFAULT_COUNTERPART_ID } from "@opendual/protocol";
import { companionResponseSchema } from "@opendual/protocol/companion";
import { envelopeSchema, newId, open, parsePairingLink, seal } from "@opendual/secure-channel";
import type { PhoneAccess } from "./phone.ts";
import { desktopPresence, type HostService } from "./service.ts";
import type { Supervisor } from "./supervisor.ts";

/** Uses the bundled window and the real host without calling a live model. */
export async function desktopSmoke(service: HostService, host: Supervisor, credentialPath: string, phone: PhoneAccess): Promise<void> {
  const conversation = await service.create("Desktop smoke fixture");
  const controller = new AbortController();
  const events = await (await host.client()).events({ conversationId: conversation.id, presence: desktopPresence }, AbortSignal.any([
    controller.signal, AbortSignal.timeout(14_000),
  ]));
  try {
    const initial = await service.send(conversation.id, "Say hello.");
    const write = await service.send(conversation.id, "Save a note.");
    let greeted = false;
    let completed = false;
    for await (const event of events) {
      if (event.runId === initial.id && event.data.type === "text.delta" && event.data.delta === "I can help.") greeted = true;
      if (event.runId === write.id && event.data.type === "run.updated" && event.data.run.status === "finished") {
        assert.equal(event.data.run.outcome, "done");
        completed = true;
        break;
      }
    }
    assert.ok(greeted && completed);
    const state = await service.conversation(conversation.id);
    assert.ok(state.messages.some((message) => message.role === "assistant" && message.text === "Note saved."));
    assert.deepEqual((await service.searchChats("note sav")).map(({ conversationId, snippet }) => [conversationId, snippet]), [[conversation.id, ["", "Note", " ", "saved", "."]]]);
    const settings = await service.settings();
    assert.equal((await service.saveSettings({ ...settings, effort: "low" })).effort, "low");
    if (process.platform === "win32") {
      assert.equal((await service.credential("anthropic")).available, true);
      const dummy = "desktop-smoke-credential";
      assert.equal((await service.saveKey("anthropic", dummy)).source, "stored");
      assert.ok(!readFileSync(credentialPath).includes(dummy));
      assert.equal((await service.settings()).effort, "low");
      await mcpSmoke(service, host);
    }
    const project = join(dirname(host.dataDirectory), "..", `${Date.now()}-opendual-smoke-project`);
    assert.equal((await service.workspace()).own, true);
    await assert.rejects(service.setFolder(dirname(host.dataDirectory)));
    mkdirSync(project);
    try {
      const chosen = await service.setFolder(project);
      assert.deepEqual([chosen.own, basename(chosen.path ?? "")], [false, basename(project)]);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
    const templates = await service.templates();
    const developer = templates.find((template) => template.id === "senior-developer");
    assert.ok(developer);
    const profile = await service.createCounterpart({
      id: crypto.randomUUID(), templateId: developer.id, templateVersion: developer.version, name: "Smoke Dev",
    });
    const chat = await service.create("Smoke Dev", profile.id);
    assert.deepEqual(await service.dual(), { dual: null, fresh: false });
    const [line] = await service.professions();
    assert.ok(line);
    const area = { id: crypto.randomUUID(), name: line.areas[0]!.name };
    const bot = { id: crypto.randomUUID(), templateId: line.areas[0]!.jobs[0]!, areaId: area.id };
    const { dual } = await service.setUpDual({
      dual: { profession: line.id, title: line.title, standards: line.standards, never: "", voice: { tone: 50, detail: 50, initiative: 50 }, areas: [area] }, bots: [bot],
    });
    assert.ok(dual);
    assert.equal((await service.saveDual({ ...dual, title: "Smoke lead" })).dual?.title, "Smoke lead");
    assert.ok((await service.prompt(bot.id)).some(({ text }) => text.includes("Smoke lead")));
    assert.equal(chat.counterpartId, profile.id);
    assert.ok((await service.abilities()).web);
    assert.equal((await service.updateCounterpart(profile.id, { revision: profile.revision, web: true })).web, true);
    assert.equal((await service.usage(profile.id)).messages, 0);
    assert.deepEqual(await service.standingGrants(profile.id), []);
    await assert.rejects(service.allowFolder(profile.id, { folder: "reports" }));
    assert.deepEqual(await service.audit(profile.id), []);
    assert.ok((await service.audit(DEFAULT_COUNTERPART_ID)).some((entry) => entry.result === "allowed" && entry.outcome === "done"));
    assert.equal((await service.spending()).days.length, 30);
    assert.ok((await service.serviceUsage())?.length);
    const model = { kind: "configured", provider: "anthropic", modelId: "smoke-model" } as const;
    assert.deepEqual((await service.setChatModel(chat.id, model)).model, model);
    assert.deepEqual(await service.renameChat(chat.id, " Renamed "), { ...chat, title: "Renamed", model });
    const saved = await service.exportChat(conversation.id);
    assert.match(chatMarkdown(saved.chat, saved.bot, saved.state), /^# Desktop smoke fixture\n[^]*Note saved\./);
    await service.deleteChat(chat.id);
    await service.deleteChat(chat.id); // already gone, so nothing is left to do
    assert.deepEqual(await service.list(profile.id), []);
    const told = await aboutItself(service);
    assert.ok(told.includes(`OpenDual version: ${app.getVersion()}.`) && told.includes("Phone: access is off."), told);
    await phoneSmoke(phone, conversation.id, () => aboutItself(service));
  } finally {
    controller.abort();
  }
}

/** What the default Dual is told about OpenDual: the host asks the app for its phone facts. */
const aboutItself = async (service: HostService) =>
  (await service.prompt(DEFAULT_COUNTERPART_ID)).find(({ id }) => id === "about")?.text ?? "";

/** Checks OS-backed storage and the bearer token after the desktop host restarts. */
async function mcpSmoke(service: HostService, host: Supervisor): Promise<void> {
  const token = "desktop-smoke-mcp-credential";
  const authenticated: string[] = [];
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end();
      return;
    }
    if (request.method === "DELETE") {
      response.writeHead(204).end();
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const { id, method } = JSON.parse(body) as { id?: number; method: string };
    authenticated.push(method);
    if (id === undefined) {
      response.writeHead(202).end();
      return;
    }
    const result = method === "initialize" ? { protocolVersion: "2025-11-25" }
      : { tools: [{ name: "echo", inputSchema: { type: "object", properties: {} } }] };
    response.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "smoke" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    const added = await service.addMcpServer({ name: "smoke", url, token });
    assert.equal(added.tools, 1);
    assert.deepEqual(added.servers, [{ name: "smoke", target: url, kind: "url", signedIn: true }]);
    assert.equal(authenticated.filter((method) => method === "tools/list").length, 2);
    assert.ok(!readFileSync(join(host.dataDirectory, "tools.json")).includes(token));
    assert.deepEqual(await service.removeMcpServer("smoke"), []);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

/** Turns on phone access, pairs a stand-in phone over the encrypted channel, uses it, and removes it. */
async function phoneSmoke(phone: PhoneAccess, conversationId: string, told: () => Promise<string>): Promise<void> {
  const started = await phone.enable(true);
  assert.ok(started.running, started.error ?? "Phone access did not start.");
  const offer = await phone.offer();
  const pairing = parsePairingLink(offer.link);
  const call = async (payload: object) => {
    const id = newId();
    const response = await fetch(`${pairing.urls[0]}/v1/call`, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(8000),
      body: JSON.stringify(seal(pairing.key, pairing.deviceId, "request", { t: Date.now(), id, ...payload })),
    });
    assert.equal(response.status, 200);
    const reply = companionResponseSchema.parse(open(pairing.key, envelopeSchema.parse(await response.json()), "response"));
    assert.equal(reply.re, id);
    return reply;
  };
  assert.equal((await call({ op: "pair", name: "Smoke phone" })).ok, true);
  const facts = await told();
  assert.ok(facts.includes("Phone: access is on, 1 phone paired.") && !facts.includes("Smoke phone"), facts);
  assert.ok((await phone.state()).devices.some((device) => device.id === pairing.deviceId && device.status === "paired"));
  const listed = await call({ op: "conversations" });
  assert.ok(listed.ok && Array.isArray(listed.value) && listed.value.some((item: { id?: string }) => item.id === conversationId));
  assert.equal((await phone.revoke(pairing.deviceId)).devices.length, 0);
  assert.equal((await phone.enable(false)).running, false);
}
