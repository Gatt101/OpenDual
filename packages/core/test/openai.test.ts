// The OpenAI-compatible provider: translation both ways, and a local fake server for HTTP behaviour.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { messageContent } from "../src/attachments.ts";
import { chatMessages, chatRequest, embed, listModels, openaiCompatibleProvider, responsesInput, responsesRequest, TurnBuilder } from "../src/providers/openai.ts";
import { ProviderError, type MessageParam, type TurnRequest } from "../src/types.ts";

describe("core messages to chat completions", () => {
  it("sends DeepSeek its reasoning back, which it requires once a request has tools", async () => {
    const bodies: string[] = [];
    const provider = openaiCompatibleProvider({ baseUrl: "https://api.deepseek.com/v1", model: "m", apiKey: "k", fetch: async (_url, init) => {
      bodies.push(String(init?.body));
      return new Response('data: {"id":"r","choices":[{"delta":{"reasoning_content":"because","content":"yes"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    } });
    const ask = { system: "", tools: [], maxTokens: 20, signal: AbortSignal.timeout(1_000), session: "a" };
    const { content } = await provider.turn({ ...ask, messages: [{ role: "user", content: "ok?" }] });
    await provider.turn({ ...ask, messages: [{ role: "assistant", content }, { role: "user", content: "sure?" }] });
    expect(JSON.parse(bodies[1]!).messages[0]).toEqual({ role: "assistant", content: "yes", reasoning_content: "because" });
    // Another chat with the same answer in it shares the provider, not the thinking.
    await provider.turn({ ...ask, session: "b", messages: [{ role: "assistant", content }, { role: "user", content: "sure?" }] });
    expect(JSON.parse(bodies[2]!).messages[0]).toEqual({ role: "assistant", content: "yes", reasoning_content: " " });
  });

  it("sends no reasoning field to a server that did not ask for it", () => {
    expect(JSON.stringify(chatMessages("", [{ role: "assistant", content: "hi" }, { role: "assistant", content: [{ type: "text", text: "hi" }] }]))).not.toContain("reasoning");
  });

  it("drops thinking, maps tool_use to tool_calls and tool_result to tool messages before user text", () => {
    const history = [
      { role: "user", content: "hi" },
      { role: "assistant", content: [
        { type: "thinking", thinking: "secret", signature: "s" },
        { type: "text", text: "Checking." },
        { type: "tool_use", id: "t1", name: "echo", input: { text: "a" } },
        { type: "tool_use", id: "t2", name: "echo", input: { text: "b" } },
      ] },
      { role: "user", content: [
        { type: "tool_result", tool_use_id: "t1", content: "echo:a" },
        { type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "echo:b" }], is_error: true },
        { type: "text", text: "and then?" },
      ] },
    ] as MessageParam[];
    expect(chatMessages("be brief", history)).toEqual([
      { role: "system", content: "be brief" },
      { role: "user", content: "hi" },
      { role: "assistant", content: "Checking.", tool_calls: [
        { id: "t1", type: "function", function: { name: "echo", arguments: "{\"text\":\"a\"}" } },
        { id: "t2", type: "function", function: { name: "echo", arguments: "{\"text\":\"b\"}" } },
      ] },
      { role: "tool", tool_call_id: "t1", content: "echo:a" },
      { role: "tool", tool_call_id: "t2", content: "Error: echo:b" },
      { role: "user", content: "and then?" },
    ]);
  });

  it("sends tools as functions and picks the token field OpenAI wants", () => {
    const request = { system: "", messages: [], maxTokens: 50, tools: [{ name: "echo", description: "Echo", input_schema: { type: "object" as const } }] };
    const body = chatRequest(request, "m");
    expect(body).toMatchObject({ model: "m", max_tokens: 50, stream: true, tools: [{ type: "function", function: { name: "echo", description: "Echo", parameters: { type: "object" } } }] });
    expect(chatRequest(request, "m", true)).toMatchObject({ max_completion_tokens: 50 });
    expect(chatRequest({ ...request, tools: [] }, "m")).not.toHaveProperty("tools");
  });

  it("sends an attached image as an image_url part beside the typed text", () => {
    const content = messageContent("What is this?", [
      { kind: "text", name: "notes.txt", mediaType: "text/plain", text: "the file" },
      { kind: "image", name: "photo.png", mediaType: "image/png", data: "iVBORw0KGgo=" },
    ]);
    expect(chatMessages("", [{ role: "user", content }])).toEqual([{
      role: "user",
      content: [
        { type: "text", text: "What is this?\nAttached file notes.txt (text/plain):\n\nthe file\nAttached image photo.png (image/png)." },
        { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
      ],
    }]);
    // Without an image the message stays a plain string, as every server expects it.
    expect(chatMessages("", [{ role: "user", content: messageContent("hi", []) }])).toEqual([{ role: "user", content: "hi" }]);
  });
});

describe("core messages to the Responses API", () => {
  it("sends a tool's picture right after the tool results, since those only hold text", () => {
    const messages: MessageParam[] = [
      { role: "assistant", content: [{ type: "tool_use", id: "a", name: "read_file", input: {} }, { type: "tool_use", id: "b", name: "echo", input: {} }] },
      { role: "user", content: [
        { type: "tool_result", tool_use_id: "a", content: [{ type: "text", text: "The picture:" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }] },
        { type: "tool_result", tool_use_id: "b", content: "echo" },
      ] },
    ];
    const note = expect.stringContaining("not a message from the owner");
    expect(chatMessages("", messages).slice(1)).toEqual([
      { role: "tool", tool_call_id: "a", content: "The picture:" }, { role: "tool", tool_call_id: "b", content: "echo" },
      { role: "user", content: [{ type: "text", text: note }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }] },
    ]);
    expect(responsesInput(messages).slice(2)).toEqual([
      { type: "function_call_output", call_id: "a", output: "The picture:" }, { type: "function_call_output", call_id: "b", output: "echo" },
      { role: "user", content: [{ type: "input_text", text: note }, { type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo=" }] },
    ]);
  });

  it("sends an attached image as an input_image beside the typed text", () => {
    const content = messageContent("", [{ kind: "image", name: "photo.jpg", mediaType: "image/jpeg", data: "/9j/4AAQSkZJRgAB" }]);
    expect(responsesRequest({ system: "", messages: [{ role: "user", content }], tools: [], maxTokens: 10 }, "m").input).toEqual([{
      role: "user",
      content: [
        { type: "input_text", text: "Attached image photo.jpg (image/jpeg)." },
        { type: "input_image", image_url: "data:image/jpeg;base64,/9j/4AAQSkZJRgAB" },
      ],
    }]);
  });
});

describe("chat completions to core messages", () => {
  it("joins streamed text and tool-call fragments, with usage", () => {
    const turn = new TurnBuilder("m");
    expect(turn.add({ id: "c1", choices: [{ delta: { content: "Hel" } }] })).toBe("Hel");
    turn.add({ choices: [{ delta: { content: "lo", tool_calls: [{ index: 0, id: "x", function: { name: "echo", arguments: "{\"te" } }] } }] });
    turn.add({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "xt\":\"a\"}" } }] }, finish_reason: "tool_calls" }] });
    turn.add({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } });
    expect(turn.message()).toMatchObject({
      role: "assistant", stop_reason: "tool_use", usage: { input_tokens: 7, output_tokens: 3 },
      content: [{ type: "text", text: "Hello" }, { type: "tool_use", id: "x", name: "echo", input: { text: "a" } }],
    });
  });

  it.each([
    ["stop", false, "end_turn"], ["stop", true, "tool_use"], ["length", true, "max_tokens"], ["content_filter", false, "refusal"],
  ])("maps finish_reason %s (calls: %s) to %s", (finish, calls, stop) => {
    const turn = new TurnBuilder("m");
    turn.add({ choices: [{ delta: calls ? { tool_calls: [{ index: 0, id: "x", function: { name: "echo", arguments: "{}" } }] } : { content: "a" }, finish_reason: finish }] });
    expect(turn.message().stop_reason).toBe(stop);
  });

  it("splits calls that come without an index and keeps a repeated name whole", () => {
    const turn = new TurnBuilder("m");
    turn.add({ choices: [{ delta: { tool_calls: [{ id: "a", function: { name: "echo", arguments: "{}" } }] } }] });
    turn.add({ choices: [{ delta: { tool_calls: [{ id: "b", function: { name: "echo", arguments: "{}" } }] }, finish_reason: "tool_calls" }] });
    expect(turn.message().content).toMatchObject([{ id: "a", name: "echo", input: {} }, { id: "b", name: "echo", input: {} }]);
    const repeated = new TurnBuilder("m");
    for (const args of ["{\"te", "xt\":\"a\"}"]) repeated.add({ choices: [{ delta: { tool_calls: [{ index: 0, id: "x", function: { name: "echo", arguments: args } }] } }] });
    expect(repeated.message().content[0]).toMatchObject({ name: "echo", input: { text: "a" } });
  });

  it("marks failed tool results and skips empty assistant turns", () => {
    const messages = chatMessages("", [
      { role: "assistant", content: [{ type: "thinking", thinking: "x", signature: "s" }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "boom", is_error: true }] },
    ] as MessageParam[]);
    expect(messages).toEqual([{ role: "tool", tool_call_id: "t", content: "Error: boom" }]);
  });

  it("keeps stored calls valid for Claude: bad arguments under _raw, safe ids and names", () => {
    const turn = new TurnBuilder("m");
    turn.add({ choices: [{ delta: { tool_calls: [{ index: 0, id: "functions.echo:0", function: { name: "", arguments: "{oops" } }] } }] });
    turn.add({ choices: [{ delta: { tool_calls: [{ index: 1, id: "b", function: { name: "echo", arguments: "[1]" } }] } }] });
    expect(turn.message().content).toMatchObject([
      { type: "tool_use", id: "functions_echo_0", name: "invalid_tool_name", input: { _raw: "{oops" } },
      { type: "tool_use", id: "b", name: "echo", input: { _raw: "[1]" } },
    ]);
  });

  it("classifies an error reported inside the stream by its code", () => {
    const bad = (() => { try { new TurnBuilder("m").add({ error: { code: 400, message: "no such model" } }); } catch (error) { return error; } })();
    expect(bad).toMatchObject({ transient: false });
    const busy = (() => { try { new TurnBuilder("m").add({ error: { code: 503, message: "busy" } }); } catch (error) { return error; } })();
    expect(busy).not.toBeInstanceOf(ProviderError);
  });
});

describe("against a local fake server", () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  async function serve(handler: (request: IncomingMessage, body: string) => { status: number; body: string }) {
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => { body += chunk; });
      request.on("end", () => {
        const answer = handler(request, body);
        response.writeHead(answer.status, { "content-type": answer.status === 200 ? "text/event-stream" : "application/json" });
        response.end(answer.body);
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  }

  const request = (onText?: (delta: string) => void): TurnRequest => ({
    system: "s", messages: [{ role: "user", content: "hi" }], tools: [], maxTokens: 100, signal: new AbortController().signal, onText,
  });
  const sse = (...chunks: object[]) => ({ status: 200, body: chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });

  it("posts to /chat/completions with the key and streams the answer", async () => {
    let seen: { url?: string; auth?: string; body?: Record<string, unknown> } = {};
    const baseUrl = await serve((incoming, body) => {
      seen = { url: incoming.url, auth: incoming.headers.authorization, body: JSON.parse(body) };
      return sse({ id: "c", choices: [{ delta: { content: "Hi " } }] }, { choices: [{ delta: { content: "there" }, finish_reason: "stop" }] });
    });
    const deltas: string[] = [];
    const message = await openaiCompatibleProvider({ baseUrl, model: "llama", apiKey: "k" }).turn(request((d) => deltas.push(d)));
    expect(seen).toMatchObject({ url: "/v1/chat/completions", auth: "Bearer k", body: { model: "llama", messages: [{ role: "system", content: "s" }, { role: "user", content: "hi" }] } });
    expect(deltas).toEqual(["Hi ", "there"]);
    expect(message).toMatchObject({ stop_reason: "end_turn", content: [{ type: "text", text: "Hi there" }] });
  });

  it("marks a 400 as not transient and keeps the server's message", async () => {
    const baseUrl = await serve(() => ({ status: 400, body: JSON.stringify({ error: { message: "bad model" } }) }));
    const error = await openaiCompatibleProvider({ baseUrl, model: "m" }).turn(request()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ transient: false, message: "400: bad model" });
  });

  it("retries a 503 and then reports it as transient", async () => {
    let calls = 0;
    const baseUrl = await serve(() => { calls++; return { status: 503, body: "{}" }; });
    const error = await openaiCompatibleProvider({ baseUrl, model: "m", maxRetries: 1 }).turn(request()).catch((e: unknown) => e);
    expect(calls).toBe(2);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ProviderError);
  });

  it("treats a stream that closes without finishing as a transient failure", async () => {
    const baseUrl = await serve(() => sse({ choices: [{ delta: { content: "half" } }] }));
    const error = await openaiCompatibleProvider({ baseUrl, model: "m", maxRetries: 0 }).turn(request()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ProviderError);
  });

  it("ignores keepalive data lines", async () => {
    const baseUrl = await serve(() => ({ status: 200, body: `data:

data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}

data: [DONE]

` }));
    expect(await openaiCompatibleProvider({ baseUrl, model: "m" }).turn(request())).toMatchObject({ content: [{ text: "ok" }] });
  });

  it("refuses to follow a redirect, which would re-send the conversation elsewhere", async () => {
    const baseUrl = await serve(() => ({ status: 307, body: "" }));
    const error = await openaiCompatibleProvider({ baseUrl, model: "m" }).turn(request()).catch((e: unknown) => e);
    expect(error).toMatchObject({ transient: false, message: expect.stringContaining("redirected") });
  });

  it("joins multi-line data fields and keeps a last event that has no trailing newline", async () => {
    const chunk = JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] });
    const split = `${chunk.slice(0, 10)}\ndata: ${chunk.slice(10)}`;
    const baseUrl = await serve(() => ({ status: 200, body: `data: ${split}` }));
    expect(await openaiCompatibleProvider({ baseUrl, model: "m" }).turn(request())).toMatchObject({ content: [{ text: "ok" }] });
  });

  it("lists a server's models with its key", async () => {
    let auth: string | undefined;
    const baseUrl = await serve((incoming) => {
      auth = incoming.headers.authorization;
      return { status: 200, body: JSON.stringify({ data: [{ id: "zeta" }, { id: "alpha" }, { id: "alpha" }, { id: 5 }] }) };
    });
    expect(await listModels({ baseUrl, apiKey: "k" })).toEqual(["alpha", "zeta"]);
    expect(auth).toBe("Bearer k");
  });

  it("refuses to send a key over plain http to another machine", async () => {
    let fetched = false;
    const provider = openaiCompatibleProvider({ baseUrl: "http://192.168.1.5:11434/v1", model: "m", apiKey: "k", fetch: async () => { fetched = true; return new Response(); } });
    const error = await provider.turn(request()).catch((e: unknown) => e);
    expect(error).toMatchObject({ transient: false });
    expect(fetched).toBe(false);
  });
});

describe("OpenAI's Responses API", () => {
  const sse = (...events: object[]) => events.map((event) => `event: x
data: ${JSON.stringify(event)}

`).join("");
  const request = (messages: MessageParam[]): TurnRequest => ({
    system: "be brief", messages, maxTokens: 100, signal: new AbortController().signal,
    tools: [{ name: "echo", description: "Echo", input_schema: { type: "object" as const } }],
  });

  it("is used for OpenAI itself, with flat function tools, instructions, and nothing stored", async () => {
    let seen: { url: string; body: Record<string, unknown> } | undefined;
    const provider = openaiCompatibleProvider({
      baseUrl: "https://api.openai.com/v1", model: "gpt-x", apiKey: "k",
      fetch: async (url, init) => {
        seen = { url: String(url), body: JSON.parse(String(init?.body)) };
        return new Response(sse(
          { type: "response.output_text.delta", delta: "Hi" },
          { type: "response.completed", response: { id: "r1", status: "completed", usage: { input_tokens: 3, output_tokens: 1 } } },
        ));
      },
    });
    expect(await provider.turn(request([{ role: "user", content: "hello" }]))).toMatchObject({ stop_reason: "end_turn", content: [{ text: "Hi" }], usage: { input_tokens: 3, output_tokens: 1 } });
    expect(seen?.url).toBe("https://api.openai.com/v1/responses");
    expect(seen?.body).toMatchObject({
      model: "gpt-x", instructions: "be brief", stream: true, store: false, max_output_tokens: 100,
      input: [{ role: "user", content: "hello" }],
      tools: [{ type: "function", name: "echo", description: "Echo", parameters: { type: "object" }, strict: false }],
    });
    expect(seen?.body).not.toHaveProperty("messages");
  });

  it("maps calls and results to function_call items and sends the call's reasoning back next turn", async () => {
    const bodies: Array<{ input: unknown[] }> = [];
    const replies = [
      sse(
        { type: "response.output_item.done", item: { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "enc" } },
        { type: "response.output_item.done", item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "echo", arguments: "{\"text\":\"a\"}" } },
        { type: "response.completed", response: { status: "completed", usage: { input_tokens: 5, output_tokens: 2 } } },
      ),
      sse({ type: "response.output_text.delta", delta: "done" }, { type: "response.completed", response: { status: "completed" } }),
    ];
    const provider = openaiCompatibleProvider({
      model: "gpt-x", api: "responses",
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(replies[bodies.length - 1]);
      },
    });
    const first = await provider.turn(request([{ role: "user", content: "echo a" }]));
    expect(first).toMatchObject({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "call_1", name: "echo", input: { text: "a" } }] });
    await provider.turn(request([
      { role: "user", content: "echo a" },
      { role: "assistant", content: first.content as never },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "a", is_error: false }] },
    ]));
    expect(bodies[1]!.input).toEqual([
      { role: "user", content: "echo a" },
      { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "enc" },
      { type: "function_call", call_id: "call_1", name: "echo", arguments: "{\"text\":\"a\"}" },
      { type: "function_call_output", call_id: "call_1", output: "a" },
    ]);
  });

  it("searches with OpenAI's own web search, and offers none on other servers", async () => {
    let body: Record<string, unknown> | undefined;
    const answering = (...items: object[]) => openaiCompatibleProvider({ model: "m", apiKey: "k", fetch: async (_url, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(sse(...items.map((item) => ({ type: "response.output_item.done", item })), { type: "response.completed", response: { usage: { input_tokens: 3, output_tokens: 4 } } }));
    } });
    const ask = { system: "Search.", query: "Who won?", signal: new AbortController().signal };
    const message = { type: "message", content: [{ type: "output_text", text: "Ada won.", annotations: [{ type: "url_citation", url: "https://a.example/", title: "A" }] }] };
    expect(await answering({ type: "web_search_call", id: "ws" }, message).search!(ask))
      .toEqual({ text: "Ada won.", sources: [{ url: "https://a.example/", title: "A" }], inputTokens: 3, outputTokens: 4 });
    expect(body).toMatchObject({ input: "Who won?", tools: [{ type: "web_search" }], store: false });
    await expect(answering(message).search!(ask)).rejects.toMatchObject({ message: expect.stringContaining("did not search"), inputTokens: 3, outputTokens: 4 });
    expect(openaiCompatibleProvider({ model: "m", baseUrl: "http://localhost:11434/v1" }).search).toBeUndefined();
    expect(openaiCompatibleProvider({ model: "m", baseUrl: "https://gateway.example/v1", api: "responses" }).search).toBeUndefined();
  });

  it("maps incomplete and refused responses, and request faults are not transient", async () => {
    const turn = async (...events: object[]) => openaiCompatibleProvider({ model: "m", api: "responses", maxRetries: 0, fetch: async () => new Response(sse(...events)) })
      .turn(request([{ role: "user", content: "x" }])).catch((error: unknown) => error);
    expect(await turn({ type: "response.incomplete", response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } } })).toMatchObject({ stop_reason: "max_tokens" });
    expect(await turn(
      { type: "response.output_item.done", item: { type: "message", content: [{ type: "refusal", refusal: "I can't help with that." }] } },
      { type: "response.completed", response: { status: "completed" } },
    )).toMatchObject({ stop_reason: "refusal", content: [{ text: "I can't help with that." }] });
    expect(await turn({ type: "error", code: "invalid_prompt", message: "bad" })).toMatchObject({ transient: false });
    expect(await turn({ type: "error", code: "server_error", message: "oops" })).not.toBeInstanceOf(ProviderError);
    expect(await turn({ type: "response.output_text.delta", delta: "half" })).toMatchObject({ message: expect.stringContaining("before finishing") });
  });

  it("keeps chat completions for every other server", () => {
    expect(responsesRequest({ system: "", messages: [], tools: [], maxTokens: 5 }, "m")).not.toHaveProperty("tools");
    expect(chatRequest({ system: "", messages: [], tools: [], maxTokens: 5 }, "m")).toHaveProperty("messages");
  });
});

describe("embeddings", () => {
  const answer = (body: object) => async () => Response.json(body);

  it("returns one unit-length vector per text, in the order of the texts", async () => {
    let sent: unknown;
    const vectors = await embed({
      baseUrl: "http://localhost:11434/v1", model: "nomic", apiKey: "k",
      fetch: async (url, init) => {
        sent = { url: String(url), body: JSON.parse(String(init?.body)), auth: new Headers(init?.headers).get("authorization") };
        return Response.json({ data: [{ index: 1, embedding: [0, 2] }, { index: 0, embedding: [3, 4] }] });
      },
    }, ["first", "second"]);
    expect(sent).toEqual({ url: "http://localhost:11434/v1/embeddings", body: { model: "nomic", input: ["first", "second"] }, auth: "Bearer k" });
    expect(vectors[0]![0]).toBeCloseTo(0.6);
    expect(vectors[0]![1]).toBeCloseTo(0.8);
    expect([...vectors[1]!]).toEqual([0, 1]);
  });

  it("takes an embedding's place in the answer when the server leaves out its index", async () => {
    const vectors = await embed({ baseUrl: "http://localhost:11434/v1", model: "m", fetch: answer({ data: [{ embedding: [1, 0] }, { embedding: [0, 1] }] }) }, ["a", "b"]);
    expect(vectors.map((vector) => [...vector])).toEqual([[1, 0], [0, 1]]);
  });

  it("rejects an answer without one usable embedding per text, and a key over plain http to another machine", async () => {
    const missing = embed({ baseUrl: "http://localhost:11434/v1", model: "m", fetch: answer({ data: [{ index: 0, embedding: [1, 0] }] }) }, ["a", "b"]);
    await expect(missing).rejects.toThrow(/one embedding per text/);
    const mixed = embed({ baseUrl: "http://localhost:11434/v1", model: "m", fetch: answer({ data: [{ index: 0, embedding: [1, 0] }, { index: 1, embedding: [1, 0, 0] }] }) }, ["a", "b"]);
    await expect(mixed).rejects.toThrow(/one embedding per text/);
    const junk = embed({ baseUrl: "http://localhost:11434/v1", model: "m", fetch: answer({ data: [{ index: 0, embedding: ["x"] }] }) }, ["a"]);
    await expect(junk).rejects.toThrow(/one embedding per text/);
    // A value too large for 32 bits would turn into Infinity, then NaN once normalized.
    const huge = embed({ baseUrl: "http://localhost:11434/v1", model: "m", fetch: answer({ data: [{ index: 0, embedding: [1e39, 1] }] }) }, ["a"]);
    await expect(huge).rejects.toThrow(/one embedding per text/);
    const wide = embed({ baseUrl: "http://localhost:11434/v1", model: "m", fetch: answer({ data: [{ index: 0, embedding: Array.from({ length: 9_000 }, () => 1) }] }) }, ["a"]);
    await expect(wide).rejects.toThrow(/one embedding per text/);
    await expect(embed({ baseUrl: "http://localhost:11434/v1", model: "m", fetch: answer({ data: null }) }, ["a"])).rejects.toThrow(/no embeddings/);
    await expect(embed({ baseUrl: "http://localhost:11434/v1", model: "m", fetch: async () => new Response("null") }, ["a"])).rejects.toThrow(/no embeddings/);
    let fetched = false;
    const remote = embed({ baseUrl: "http://192.168.1.5:11434/v1", model: "m", apiKey: "k", fetch: async () => { fetched = true; return new Response(); } }, ["a"]);
    await expect(remote).rejects.toMatchObject({ transient: false });
    expect(fetched).toBe(false);
  });
});
