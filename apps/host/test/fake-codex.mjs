// A local app-server fixture with the same message, tool and turn notifications as Codex.
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const args = process.argv.slice(2);
const log = process.env.FAKE_CODEX_LOG;
if (args[0] === "login" && args[1] === "status") {
  console.log("Logged in using ChatGPT");
  process.exit(0);
}
if (args[0] !== "app-server" || args[2] !== "stdio://") process.exit(1);

const emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const notify = (method, params) => emit({ method, params });
let threadRequest;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const reply = (result) => emit({ id, result });
  if (method === "initialize") {
    reply({ userAgent: "fake-codex" });
  } else if (method === "model/list") {
    reply({ nextCursor: null, data: [
      { id: "gpt-a", model: "gpt-a", displayName: "GPT-A", hidden: false, isDefault: true },
      { id: "gpt-hidden", model: "gpt-hidden", displayName: "Hidden", hidden: true, isDefault: false },
      { id: "gpt-b", model: "gpt-b", displayName: "GPT-B", hidden: false, isDefault: false },
    ] });
  } else if (method === "thread/start" || method === "thread/resume") {
    threadRequest = { method, params };
    reply({ thread: { id: params.threadId ?? "thread-1" } });
  } else if (method === "turn/start") {
    const { threadId, cwd } = params;
    const input = params.input[0].text;
    const turnId = "turn-1";
    if (log) appendFileSync(log, `${JSON.stringify({
      args, input, threadRequest, turn: params, openaiKey: process.env.OPENAI_API_KEY ?? null,
      composioKey: process.env.COMPOSIO_API_KEY ?? null,
    })}\n`);
    reply({ turn: { id: turnId, status: "inProgress" } });
    if (input.endsWith("Write a file") && params.sandboxPolicy.type === "workspaceWrite") {
      writeFileSync(join(cwd, "hello.txt"), "Fixture file written.");
    }
    notify("item/agentMessage/delta", { threadId, turnId, itemId: "m1", delta: "Hello " });
    if (input.endsWith("Hold the reply")) {
      while (!existsSync(join(cwd, "release-reply"))) await delay(20);
    }
    const tool = { id: "c1", type: "commandExecution", command: "dir", status: "inProgress" };
    notify("item/started", { threadId, turnId, item: tool });
    notify("item/completed", { threadId, turnId, item: { ...tool, exitCode: 0, status: "completed" } });
    notify("item/agentMessage/delta", { threadId, turnId, itemId: "m1", delta: `from ${threadId}` });
    notify("item/completed", { threadId, turnId, item: { type: "agentMessage", id: "m1", text: `Hello from ${threadId}` } });
    notify("thread/tokenUsage/updated", { threadId, turnId, tokenUsage: { last: { inputTokens: 10, outputTokens: 5 } } });
    notify("turn/completed", { threadId, turn: { id: turnId, status: "completed" } });
  }
}
