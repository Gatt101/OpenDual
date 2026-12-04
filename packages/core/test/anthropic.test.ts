// The Claude provider against a local fake API: no network, no key, real SDK errors.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, expect, it } from "vitest";
import { anthropicProvider } from "../src/providers/anthropic.ts";
import { ProviderError, type CompactionBlock, type TurnRequest } from "../src/types.ts";

let server: Server | undefined;
afterEach(() => server?.close());

async function providerAnswering(status: number) {
  server = createServer((_, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "nope" } }));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return anthropicProvider({ client: new Anthropic({ apiKey: "test", baseURL: `http://127.0.0.1:${port}`, maxRetries: 0 }) });
}

const request: TurnRequest = { system: "", messages: [{ role: "user", content: "hi" }], tools: [], maxTokens: 100, signal: new AbortController().signal };

it("marks a 400 as not transient", async () => {
  const error = await (await providerAnswering(400)).turn(request).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ProviderError);
  expect((error as ProviderError).transient).toBe(false);
});

it("leaves a 503 transient", async () => {
  const error = await (await providerAnswering(503)).turn(request).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(Anthropic.APIError);
  expect(error).not.toBeInstanceOf(ProviderError);
});

it("requests native compaction, sends the signed block back with the same beta, and falls back to its summary if refused", async () => {
  const block: CompactionBlock = { type: "compaction", content: "Summary", encrypted_content: "opaque", signature: "signed" };
  const requests: { beta: string | null; body: unknown }[] = [];
  const client = new Anthropic({
    apiKey: "test", maxRetries: 0,
    fetch: async (input, init) => {
      const sent = new Request(input, init);
      requests.push({ beta: sent.headers.get("anthropic-beta"), body: await sent.json() });
      if (requests.length === 1) return Response.json({ content: [block], stop_reason: "compaction", usage: { input_tokens: 90, output_tokens: 12 } });
      return Response.json({ type: "error", error: { type: "invalid_request_error", message: "test turn" } }, { status: 400 });
    },
  });
  const provider = anthropicProvider({ client });
  const result = await provider.compact!(request);
  expect(result).toEqual({ block, outputTokens: 12 });
  const history = [{ role: "assistant" as const, content: [result!.block] }, ...request.messages];
  await expect(provider.turn({ ...request, messages: history })).rejects.toThrow("test turn");
  expect(requests).toMatchObject([
    { beta: expect.stringContaining("compact-2026-09-04"), body: { compaction: { type: "summarize" }, messages: request.messages } },
    { beta: expect.stringContaining("compact-2026-09-04"), body: { messages: history } },
    // Refused once: the same turn again, with the block's summary as a host note and without the compaction beta.
    { body: { messages: [{ role: "user", content: expect.stringContaining("<summary>\nSummary\n</summary>") }, ...request.messages] } },
  ]);
  expect(requests[2]!.beta).not.toContain("compact-2026-09-04");
});
