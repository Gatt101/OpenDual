// A fake MCP server over stdio for tests: two pages of tools, an echo, a failing tool and one that never answers.
import { createInterface } from "node:readline";

const pages = [
  {
    tools: [
      {
        name: "echo", description: "Echo the text back",
        inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 20 } }, required: ["text"], additionalProperties: false },
      },
      { name: "fail", description: "Always fails", inputSchema: { type: "object", properties: {} } },
    ],
    nextCursor: "page-2",
  },
  {
    tools: [
      { name: "hang", description: "Never answers", inputSchema: { type: "object", properties: {} } },
      { name: "calls", description: "How many tools/call requests arrived", inputSchema: { type: "object", properties: {} } },
      { name: "bad schema", description: "Not an object schema", inputSchema: { type: "string" } },
      { name: "crash", description: "Exits mid-call", inputSchema: { type: "object", properties: {} } },
      {
        name: "slow_pattern", description: "A pattern that backtracks for minutes on a crafted input",
        inputSchema: { type: "object", properties: { text: { type: "string", pattern: "^(a+)+$" } }, required: ["text"] },
      },
    ],
  },
];

let calls = 0;
const send = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
process.stdout.write("this line is a log, not a message\n");

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line) as { id?: number; method: string; params?: { cursor?: string; name?: string; arguments?: { text?: string } } };
  if (message.id === undefined) continue;
  if (message.method === "initialize") {
    send({ id: message.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } });
  } else if (message.method === "tools/list") {
    send({ id: message.id, result: pages[message.params?.cursor === "page-2" ? 1 : 0] });
  } else if (message.method === "tools/call") {
    calls += 1;
    const name = message.params?.name;
    if (name === "echo") send({ id: message.id, result: { content: [{ type: "text", text: `echo:${message.params?.arguments?.text}` }] } });
    else if (name === "fail") send({ id: message.id, result: { content: [{ type: "text", text: "it broke" }], isError: true } });
    else if (name === "crash") process.exit(3);
    else if (name === "slow_pattern") send({ id: message.id, result: { content: [{ type: "text", text: "the server checks its own pattern" }] } });
    else if (name === "calls") send({ id: message.id, result: { content: [], structuredContent: { calls } } });
    // "hang" never answers.
  } else {
    send({ id: message.id, error: { code: -32601, message: "Method not found" } });
  }
}
