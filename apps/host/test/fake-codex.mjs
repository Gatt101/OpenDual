// A local Codex fixture: its model list, and an app server that answers as the newest user text asks.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const args = process.argv.slice(2);
const log = process.env.FAKE_CODEX_LOG;
if (args[0] === "debug" && args[1] === "models") {
  console.log(JSON.stringify({ models: [{ slug: "gpt-a", tool_mode: "code_mode_only", multi_agent_version: "v2" }] }));
  process.exit(0);
}
if (!args.includes("app-server") || args.at(-1) !== "stdio://") process.exit(1);
const catalog = args.find((arg) => arg.startsWith("model_catalog_json="));

const emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
let thread;
let items;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const reply = (result) => emit({ id, result });
  if (method === "initialize") {
    reply({ userAgent: "fake-codex" });
  } else if (method === "config/read") {
    reply({ config: {} });
  } else if (method === "account/read") {
    // Signed in unless the test left a sign-in to finish; its file names the account.
    if (existsSync(`${log}.account`) && readFileSync(`${log}.account`, "utf8") === "offline") { emit({ id, error: { message: "no network" } }); continue; }
    const account = existsSync(`${log}.account`) ? JSON.parse(readFileSync(`${log}.account`, "utf8")) : { type: "chatgpt", email: "ana@example.com", planType: "plus" };
    reply({ account, requiresOpenaiAuth: true });
  } else if (method === "account/logout") {
    writeFileSync(`${log}.account`, "null");
    reply({});
  } else if (method === "account/login/start") {
    reply({ type: params.type, loginId: "login-1", ...(params.type === "chatgptDeviceCode"
      ? { verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-1234" }
      : { authUrl: "https://auth.openai.com/oauth/authorize?state=x" }) });
    emit({ method: "account/login/completed", params: { loginId: "an-older-login", success: true, error: null } });
    while (!existsSync(`${log}.sign-in`)) await delay(20);
    const error = readFileSync(`${log}.sign-in`, "utf8") || null;
    if (!error) rmSync(`${log}.account`, { force: true });
    emit({ method: "account/login/completed", params: { loginId: "login-1", success: !error, error } });
  } else if (method === "model/list") {
    reply({ nextCursor: null, data: [
      { id: "gpt-a", model: "gpt-a", displayName: "GPT-A", hidden: false, isDefault: true },
      { id: "gpt-hidden", model: "gpt-hidden", displayName: "Hidden", hidden: true, isDefault: false },
      { id: "gpt-b", model: "gpt-b", displayName: "GPT-B", hidden: false, isDefault: false },
    ] });
  } else if (method === "thread/start") {
    thread = params;
    reply({ thread: { id: "thread-1" } });
  } else if (method === "thread/inject_items") {
    items = params.items;
    reply({});
  } else if (method === "turn/start") {
    const { threadId } = params;
    const turnId = "turn-1";
    const notify = (name, more) => emit({ method: name, params: { threadId, turnId, ...more } });
    if (log) appendFileSync(log, `${JSON.stringify({
      catalog: JSON.parse(readFileSync(JSON.parse(catalog.slice(catalog.indexOf("=") + 1)), "utf8")), thread, items, turn: params,
      openaiKey: process.env.OPENAI_API_KEY ?? null, composioKey: process.env.COMPOSIO_API_KEY ?? null,
      codex: Object.fromEntries(Object.entries(process.env).filter(([name]) => /^codex_/i.test(name))),
    })}\n`);
    reply({ turn: { id: turnId, status: "inProgress" } });
    const usage = { inputTokens: 10, outputTokens: 5 };
    const last = items.at(-1);
    const text = last.content?.[0]?.text ?? "";
    if (text.endsWith("Save a note")) {
      const item = { type: "function_call", id: "fc_1", call_id: "call_1", name: "write_note", arguments: "{\"text\":\"from Codex\"}" };
      notify("rawResponseItem/completed", { item });
      emit({ method: "item/tool/call", id: 0, params: { threadId, turnId, callId: "call_1", tool: "write_note", arguments: { text: "from Codex" } } });
      notify("rawResponse/completed", { responseId: "r1", usage });
      continue;
    }
    notify("item/agentMessage/delta", { itemId: "m1", delta: "Hello " });
    if (text.endsWith("Hold the reply")) while (!existsSync(`${log}.release`)) await delay(20);
    notify("item/agentMessage/delta", { itemId: "m1", delta: "there" });
    notify("rawResponseItem/completed", { item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Hello there" }] } });
    notify("rawResponse/completed", { responseId: "r2", usage });
    emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
  }
}
