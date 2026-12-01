// The Claude provider against a local fake API: no network, no key, real SDK errors.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, expect, it } from "vitest";
import { anthropicProvider } from "../src/providers/anthropic.ts";
import { ProviderError, type TurnRequest } from "../src/core/types.ts";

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
