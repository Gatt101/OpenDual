// Any server that speaks OpenAI's APIs: OpenAI itself through the Responses API, and OpenRouter, Ollama, LM Studio and
// the rest through chat completions. Plain fetch, so the core stays portable. Core messages (the Anthropic shape) are
// translated to either API and back.
import { ProviderError, type Message, type MessageParam, type Provider, type ToolSpec, type TurnRequest } from "../types.ts";

export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";

export interface OpenAICompatibleOptions {
  /** The API root, ending before `/chat/completions`, e.g. `http://localhost:11434/v1` for Ollama. */
  baseUrl?: string;
  model: string;
  /** Sent as a bearer token. Local servers need none. */
  apiKey?: string;
  /** Retries of a failed connection or 408/409/429/5xx, only while no text has been shown. */
  maxRetries?: number;
  fetch?: typeof fetch;
  /**
   * Which API to call. OpenAI itself gets the Responses API (its current API: newer models reject tools with
   * reasoning on chat completions); every other server gets chat completions, the format they implement.
   */
  api?: "responses" | "chat";
}

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ChatToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
interface ChatToolCall { id: string; type: "function"; function: { name: string; arguments: string } }
interface ChatChunk {
  id?: string;
  choices?: Array<{
    delta?: { content?: string | null; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: { message?: string; code?: number | string };
}

export function openaiCompatibleProvider(options: OpenAICompatibleOptions): Provider {
  const root = new URL(options.baseUrl ?? DEFAULT_OPENAI_BASE_URL);
  const responses = (options.api ?? (root.hostname === "api.openai.com" ? "responses" : "chat")) === "responses";
  const endpoint = new URL(`${root.href.replace(/\/+$/, "")}/${responses ? "responses" : "chat/completions"}`);
  const send = options.fetch ?? globalThis.fetch;
  const maxRetries = options.maxRetries ?? 2;
  // Reasoning items must go back with the tool calls they led to. They are kept here, by call id, instead of in the
  // saved conversation, so another provider never receives OpenAI-only data. After a restart they are simply gone.
  const reasoning = new Map<string, ReasoningItem[]>();
  return {
    id: `openai-compatible:${options.model}@${root.host}`,
    async turn(request) {
      if (options.apiKey && endpoint.protocol !== "https:" && !isLoopback(endpoint.hostname)) {
        throw new ProviderError(`Refusing to send the API key over plain http to ${endpoint.host}. Use https.`, false);
      }
      for (let attempt = 0; ; attempt++) {
        let shown = false;
        try {
          return await once(request, () => { shown = true; });
        } catch (error) {
          if (error instanceof ProviderError || shown || request.signal.aborted || attempt >= maxRetries) throw error;
          await pause(500 * 2 ** attempt, request.signal);
        }
      }
    },
  };

  async function once(request: TurnRequest, onShown: () => void): Promise<Message> {
    const response = await send(endpoint, {
      method: "POST",
      signal: request.signal,
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
      },
      body: JSON.stringify(responses ? responsesRequest(request, options.model, reasoning) : chatRequest(request, options.model, endpoint.hostname === "api.openai.com")),
      // A redirect would re-send the whole conversation to another address (fetch drops only the key), so none is followed.
      redirect: "manual",
    });
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      throw new ProviderError("The provider redirected the request. Set the final server URL in Settings.", false);
    }
    if (!response.ok) throw await httpError(response);
    if (!response.body) throw new Error("The provider sent an empty response.");
    const turn = responses ? new ResponsesBuilder(options.model) : new TurnBuilder(options.model);
    for await (const chunk of events(response.body, request.signal)) {
      const delta = turn.add(chunk as ChatChunk & ResponsesEvent);
      if (delta) {
        onShown();
        request.onText?.(delta);
      }
    }
    // A clean close with no finish_reason is a cut-off answer, not a finished one (or not a chat stream at all).
    if (!turn.finished) throw new Error("The provider closed the stream before finishing the answer.");
    if (turn instanceof ResponsesBuilder) {
      for (const [callId, items] of turn.reasoningByCall()) reasoning.set(callId, items);
      // ponytail: keeps the newest 1,000 calls' reasoning; older ones are dropped (the model then re-reasons).
      for (const key of reasoning.keys()) if (reasoning.size > 1_000) reasoning.delete(key);
    }
    return turn.message();
  }
}

/** A reasoning item as the Responses API returns it, kept to send back (encrypted, since nothing is stored). */
interface ReasoningItem { type: "reasoning"; id: string; summary?: unknown[]; encrypted_content?: string | null }
type ResponsesItem = {
  type: string; id?: string; call_id?: string; name?: string; arguments?: string;
  content?: Array<{ type: string; text?: string; refusal?: string }>; summary?: unknown[]; encrypted_content?: string | null;
};
interface ResponsesEvent {
  type?: string;
  delta?: string;
  item?: ResponsesItem;
  response?: {
    id?: string; status?: string; usage?: { input_tokens?: number; output_tokens?: number } | null;
    incomplete_details?: { reason?: string } | null; error?: { code?: string | null; message?: string } | null;
  };
  code?: string | null;
  message?: string;
}

/**
 * The Responses API request for one turn. Exported for the translation tests. Nothing is stored at OpenAI
 * (`store: false`): the whole conversation is sent each turn, as with chat completions.
 */
export function responsesRequest(request: Pick<TurnRequest, "system" | "messages" | "tools" | "maxTokens">, model: string,
  reasoning: ReadonlyMap<string, ReasoningItem[]> = new Map()) {
  return {
    model,
    ...(request.system ? { instructions: request.system } : {}),
    input: responsesInput(request.messages, reasoning),
    max_output_tokens: request.maxTokens,
    stream: true,
    store: false,
    include: ["reasoning.encrypted_content"],
    ...(request.tools.length ? {
      // Not strict: strict mode needs every property required and no extra keys, which tool schemas rarely are.
      tools: request.tools.map((tool) => ({ type: "function", name: tool.name, description: tool.description ?? "", parameters: tool.input_schema, strict: false })),
    } : {}),
  };
}

function toolResultText(block: { content?: unknown; is_error?: boolean }): string {
  const content = typeof block.content === "string" ? block.content
    : (Array.isArray(block.content) ? block.content as Array<{ type: string; text?: string }> : []).flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n");
  // Neither OpenAI API has an error flag on a tool result, so the text carries it.
  return block.is_error && !/^(Error|Not run)\b/.test(content) ? `Error: ${content}` : content;
}

/** Core messages as Responses input items. Thinking blocks are dropped; reasoning kept by call id goes back first. */
export function responsesInput(messages: readonly MessageParam[], reasoning: ReadonlyMap<string, ReasoningItem[]> = new Map()): unknown[] {
  const out: unknown[] = [];
  for (const message of messages) {
    const blocks = message.content ?? "";
    if (typeof blocks === "string") {
      if (blocks) out.push({ role: message.role, content: blocks });
      continue;
    }
    const text = blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
    if (message.role === "assistant") {
      const calls = blocks.flatMap((block) => (block.type === "tool_use" ? [block] : []));
      for (const call of calls) {
        for (const item of reasoning.get(call.id) ?? []) out.push({ type: "reasoning", id: item.id, summary: item.summary ?? [], encrypted_content: item.encrypted_content });
      }
      if (text) out.push({ role: "assistant", content: text });
      for (const call of calls) out.push({ type: "function_call", call_id: call.id, name: call.name, arguments: JSON.stringify(call.input ?? {}) });
      continue;
    }
    // Tool outputs must directly follow the calls they answer, so they go before any user text.
    for (const block of blocks) {
      if (block.type === "tool_result") out.push({ type: "function_call_output", call_id: block.tool_use_id, output: toolResultText(block) });
    }
    if (text) out.push({ role: "user", content: text });
  }
  return out;
}

/** 5xx-style and rate-limit codes are transient; any other code is the request's fault and does not open the breaker. */
function responsesError(error: { code?: string | null; message?: string } | null | undefined): Error {
  const message = `The provider failed: ${error?.message ?? "unknown error"}${error?.code ? ` (${error.code})` : ""}`;
  return !error?.code || /server_error|rate_limit|overloaded|timeout|unavailable/i.test(error.code) ? new Error(message) : new ProviderError(message, false);
}

/** Collects a streamed Responses API turn into one core message. Exported for the translation tests. */
export class ResponsesBuilder {
  private text = "";
  private readonly items: ResponsesItem[] = [];
  private status: { done: boolean; reason?: string } = { done: false };
  private usage = { input_tokens: 0, output_tokens: 0 };
  private id = "";
  private readonly model: string;
  constructor(model: string) {
    this.model = model;
  }

  get finished(): boolean {
    return this.status.done;
  }

  /** Adds one event and returns the text it carried. */
  add(event: ResponsesEvent): string {
    if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
      this.text += event.delta;
      return event.delta;
    }
    if (event.type === "response.output_item.done" && event.item) this.items.push(event.item);
    if (event.type === "response.completed" || event.type === "response.incomplete") {
      this.id = event.response?.id ?? "";
      this.usage = { input_tokens: event.response?.usage?.input_tokens ?? 0, output_tokens: event.response?.usage?.output_tokens ?? 0 };
      this.status = { done: true, reason: event.response?.incomplete_details?.reason };
    }
    if (event.type === "response.failed") throw responsesError(event.response?.error);
    if (event.type === "error") throw responsesError({ code: event.code, message: event.message });
    return "";
  }

  /** Each tool call's reasoning, keyed by the call id the stored message uses, to send back next turn. */
  reasoningByCall(): Map<string, ReasoningItem[]> {
    const reasoning = this.items.filter((item): item is ReasoningItem => item.type === "reasoning" && typeof item.id === "string");
    const first = this.calls()[0];
    return new Map(first && reasoning.length ? [[first.id, reasoning]] : []);
  }

  private calls() {
    return this.items.filter((item) => item.type === "function_call").map((item, index) => ({
      type: "tool_use", id: safeName(item.call_id ?? "") || `call_${safeName(this.id) || "turn"}_${index}`,
      name: safeName(item.name ?? "").slice(0, 64) || "invalid_tool_name", input: parseArguments(item.arguments ?? ""),
    }));
  }

  message(): Message {
    const parts = this.items.filter((item) => item.type === "message").flatMap((item) => item.content ?? []);
    const refusal = parts.flatMap((part) => (part.type === "refusal" && part.refusal ? [part.refusal] : [])).join("\n");
    const text = this.text || parts.flatMap((part) => (part.type === "output_text" && part.text ? [part.text] : [])).join("\n") || refusal;
    const calls = this.calls();
    const stop = refusal || this.status.reason === "content_filter" ? "refusal"
      : this.status.reason === "max_output_tokens" ? "max_tokens" : calls.length ? "tool_use" : "end_turn";
    return {
      id: this.id || "response", type: "message", role: "assistant", model: this.model,
      content: [...(text ? [{ type: "text", text, citations: null }] : []), ...calls],
      stop_reason: stop, stop_sequence: null, usage: this.usage,
    } as unknown as Message;
  }
}

/** The chat completions request for one turn. Exported for the translation tests. */
export function chatRequest(request: Pick<TurnRequest, "system" | "messages" | "tools" | "maxTokens">, model: string, openai = false) {
  return {
    model,
    messages: chatMessages(request.system, request.messages),
    // OpenAI's reasoning models reject max_tokens; the other servers know only max_tokens.
    [openai ? "max_completion_tokens" : "max_tokens"]: request.maxTokens,
    stream: true,
    stream_options: { include_usage: true },
    ...(request.tools.length ? { tools: request.tools.map(chatTool) } : {}),
  };
}

function chatTool(tool: ToolSpec) {
  return { type: "function", function: { name: tool.name, description: tool.description ?? "", parameters: tool.input_schema } };
}

/** Core messages as chat messages. Thinking blocks are dropped; tool results become `tool` messages. */
export function chatMessages(system: string, messages: readonly MessageParam[]): ChatMessage[] {
  const out: ChatMessage[] = system ? [{ role: "system", content: system }] : [];
  for (const message of messages) {
    const blocks = message.content ?? "";
    if (typeof blocks === "string") {
      out.push({ role: message.role, content: blocks });
      continue;
    }
    // ponytail: only text, tool_use and tool_result cross over; images and documents are dropped until a tool sends them.
    const text = blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
    if (message.role === "assistant") {
      const calls = blocks.flatMap((block): ChatToolCall[] => block.type === "tool_use"
        ? [{ id: block.id, type: "function", function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) } }]
        : []);
      // A turn with neither (thinking only, from another provider) would be rejected as empty.
      if (text || calls.length) out.push({ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // Tool results must directly follow the assistant turn that called them, so they go before any user text.
    for (const block of blocks) {
      if (block.type !== "tool_result") continue;
      const content = typeof block.content === "string" ? block.content
        : (block.content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
      // Chat completions have no error flag, so the text carries it.
      out.push({ role: "tool", tool_call_id: block.tool_use_id, content: block.is_error && !/^(Error|Not run)\b/.test(content) ? `Error: ${content}` : content });
    }
    if (text) out.push({ role: "user", content: text });
  }
  return out;
}

/** Collects streamed chunks into one core message. Exported for the translation tests. */
export class TurnBuilder {
  private id = "";
  private text = "";
  private finish: string | null = null;
  private readonly calls = new Map<number, { id: string; name: string; arguments: string }>();
  private usage = { input_tokens: 0, output_tokens: 0 };
  private readonly model: string;
  constructor(model: string) {
    this.model = model;
  }

  get finished(): boolean {
    return this.finish !== null;
  }

  /** Adds one chunk and returns the text it carried. */
  add(chunk: ChatChunk): string {
    if (chunk.error) {
      // Servers such as OpenRouter report request faults (a bad model, too much context) inside a 200 stream.
      const code = Number(chunk.error.code);
      const message = `The provider failed mid-answer: ${chunk.error.message ?? "unknown error"}`;
      throw Number.isInteger(code) && code >= 400 && code < 600 ? statusError(code, message) : new Error(message);
    }
    this.id ||= chunk.id ?? "";
    if (chunk.usage) {
      this.usage = { input_tokens: chunk.usage.prompt_tokens ?? 0, output_tokens: chunk.usage.completion_tokens ?? 0 };
    }
    let text = "";
    for (const choice of chunk.choices ?? []) {
      this.finish = choice.finish_reason ?? this.finish;
      text += choice.delta?.content ?? "";
      for (const part of choice.delta?.tool_calls ?? []) {
        // Some servers leave out index and send each whole call on its own: a new id starts a new call.
        const last = this.calls.get(this.calls.size - 1);
        const index = part.index ?? (!last || (part.id && part.id !== last.id) ? this.calls.size : this.calls.size - 1);
        const call = this.calls.get(index) ?? { id: "", name: "", arguments: "" };
        call.id ||= part.id ?? "";
        call.name ||= part.function?.name ?? "";
        call.arguments += part.function?.arguments ?? "";
        this.calls.set(index, call);
      }
    }
    this.text += text;
    return text;
  }

  message(): Message {
    // Stored calls must also be valid for Claude, in case the owner switches providers: ids and names match
    // ^[a-zA-Z0-9_-]+$ and the input is always an object. The loop's schema check still rejects a bad call.
    const calls = [...this.calls.entries()].sort(([a], [b]) => a - b).map(([index, call]) => ({
      type: "tool_use",
      id: safeName(call.id) || `call_${safeName(this.id) || "turn"}_${index}`,
      name: safeName(call.name).slice(0, 64) || "invalid_tool_name",
      input: parseArguments(call.arguments),
    }));
    const content = [...(this.text ? [{ type: "text", text: this.text, citations: null }] : []), ...calls];
    return {
      id: this.id || "chat", type: "message", role: "assistant", model: this.model, content,
      stop_reason: stopReason(this.finish, calls.length > 0), stop_sequence: null, usage: this.usage,
    } as unknown as Message;
  }
}

/** finish_reason as the core's stop reason. Ollama reports "stop" on tool calls, so the calls decide. */
function stopReason(finish: string | null, hasCalls: boolean): string {
  if (finish === "length") return "max_tokens";
  if (finish === "content_filter") return "refusal";
  return hasCalls ? "tool_use" : "end_turn";
}

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/** Arguments that are not a JSON object are kept under `_raw`, so the schema check rejects them and tells the model. */
function parseArguments(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : { _raw: text };
  } catch {
    return { _raw: text };
  }
}

/** A server can stream at most this much, and one line at most a sixteenth of it, before the turn fails. */
const MAX_STREAM_CHARS = 16 * 1024 * 1024;
const MAX_LINE_CHARS = MAX_STREAM_CHARS / 16;

/**
 * The JSON payloads of a server-sent event stream, up to `[DONE]`. Uses the stream reader, not async iteration,
 * which React Native's fetch lacks. Multi-line `data:` fields are joined, as the SSE format requires.
 */
async function* events(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<ChatChunk | ResponsesEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let total = 0;
  let data: string[] = [];
  const dispatch = function* (): Generator<ChatChunk | "done"> {
    const payload = data.join("\n").trim();
    data = [];
    if (!payload) return; // keepalive
    if (payload === "[DONE]") {
      yield "done";
      return;
    }
    try {
      yield JSON.parse(payload) as ChatChunk;
    } catch {
      throw new Error(`The provider sent an unreadable stream event: ${payload.slice(0, 200)}`);
    }
  };
  // `text` always ends with a newline; the empty piece after it is not a blank line, so it is dropped.
  const lines = function* (text: string): Generator<ChatChunk | "done"> {
    for (const raw of text.split("\n").slice(0, -1)) {
      const line = raw.replace(/\r$/, "");
      if (line === "") yield* dispatch();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
  };
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      const text = done ? decoder.decode() : decoder.decode(value, { stream: true });
      total += text.length;
      if (total > MAX_STREAM_CHARS) throw new Error("The provider sent more data than one answer can hold.");
      buffer += text;
      const end = done ? buffer.length : buffer.lastIndexOf("\n") + 1;
      const complete = buffer.slice(0, end);
      buffer = buffer.slice(end);
      if (buffer.length > MAX_LINE_CHARS) throw new Error("The provider sent an oversized stream line.");
      // At the end, a last event without its trailing blank line still counts.
      for (const event of lines(done ? `${complete}\n\n` : complete)) {
        if (event === "done") return;
        yield event;
      }
      if (done) return;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/** 408, 409, 429 and 5xx are transient. Every other status is the request's fault and does not open the breaker. */
function statusError(status: number, message: string): Error {
  return status >= 500 || status === 408 || status === 409 || status === 429 ? new Error(message) : new ProviderError(message, false, status);
}

async function httpError(response: Response): Promise<Error> {
  const body = await readCapped(response, 2_000);
  let detail = body.trim() || response.statusText;
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
    detail = (typeof parsed.error === "string" ? parsed.error : parsed.error?.message) ?? parsed.message ?? detail;
  } catch { /* not JSON: keep the raw text */ }
  return statusError(response.status, `${response.status}: ${detail}`);
}

/** At most `limit` characters of a body, without reading the rest of it. */
async function readCapped(response: Response, limit: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.length < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } catch { /* a broken error body still leaves the status */ } finally {
    reader.cancel().catch(() => {});
  }
  return text.slice(0, limit);
}

/** The model ids a server offers (`GET /models`), as suggestions for the owner. Same key rules as a turn. */
export async function listModels(options: Omit<OpenAICompatibleOptions, "model" | "maxRetries"> & { signal?: AbortSignal }): Promise<string[]> {
  const root = new URL(options.baseUrl ?? DEFAULT_OPENAI_BASE_URL);
  const endpoint = new URL(`${root.href.replace(/\/+$/, "")}/models`);
  if (options.apiKey && endpoint.protocol !== "https:" && !isLoopback(endpoint.hostname)) {
    throw new ProviderError(`Refusing to send the API key over plain http to ${endpoint.host}. Use https.`, false);
  }
  const response = await (options.fetch ?? globalThis.fetch)(endpoint, {
    signal: options.signal, redirect: "manual",
    headers: options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {},
  });
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    throw new ProviderError("The provider redirected the request. Set the final server URL in Settings.", false);
  }
  if (!response.ok) throw await httpError(response);
  let body: { data?: Array<{ id?: unknown }> };
  try {
    body = JSON.parse(await readCapped(response, 8 * 1024 * 1024)) as typeof body;
  } catch {
    throw new Error("The provider sent an unreadable model list.");
  }
  const ids = (body.data ?? []).flatMap((model) => (typeof model.id === "string" && model.id.length <= 200 ? [model.id] : []));
  return [...new Set(ids)].sort().slice(0, 1_000);
}

/**
 * Embeddings for the texts, in order (`POST /embeddings`), each scaled to length 1 so a dot product is the cosine
 * similarity. Same key rules as a turn.
 */
/** Larger than any common embedding model's output, so a runaway answer cannot fill memory. */
const MAX_DIMENSIONS = 8_192;

export async function embed(
  // The server is always named: the texts are the owner's memory, so they never go to a default server.
  options: Omit<OpenAICompatibleOptions, "maxRetries" | "api" | "baseUrl"> & { baseUrl: string; signal?: AbortSignal },
  texts: readonly string[],
): Promise<Float32Array[]> {
  const root = new URL(options.baseUrl);
  const endpoint = new URL(`${root.href.replace(/\/+$/, "")}/embeddings`);
  if (options.apiKey && endpoint.protocol !== "https:" && !isLoopback(endpoint.hostname)) {
    throw new ProviderError(`Refusing to send the API key over plain http to ${endpoint.host}. Use https.`, false);
  }
  const response = await (options.fetch ?? globalThis.fetch)(endpoint, {
    method: "POST", signal: options.signal, redirect: "manual",
    headers: { "content-type": "application/json", ...(options.apiKey && { authorization: `Bearer ${options.apiKey}` }) },
    body: JSON.stringify({ model: options.model, input: texts }),
  });
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    throw new ProviderError("The embeddings server redirected the request. Set the final server URL in Settings.", false);
  }
  if (!response.ok) throw await httpError(response);
  let data: unknown;
  try {
    // 16 MiB holds a batch of 16 embeddings of the largest common sizes several times over.
    data = (JSON.parse(await readCapped(response, 16 * 1024 * 1024)) as { data?: unknown } | null)?.data;
  } catch {
    throw new Error("The embeddings server sent an unreadable answer.");
  }
  if (!Array.isArray(data)) throw new Error("The embeddings server sent an answer with no embeddings.");
  const vectors: Float32Array[] = [];
  for (const [position, item] of data.entries()) {
    const { index = position, embedding } = (item ?? {}) as { index?: unknown; embedding?: unknown };
    if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= texts.length) continue;
    if (!Array.isArray(embedding) || embedding.length > MAX_DIMENSIONS || !embedding.every((value) => typeof value === "number")) continue;
    // Checked after narrowing to 32 bits, where a huge value becomes Infinity and normalizing would make NaN.
    const vector = Float32Array.from(embedding as number[]);
    let sum = 0;
    for (const value of vector) sum += value * value;
    const length = Math.sqrt(sum);
    if (Number.isFinite(length) && length > 0) vectors[index as number] = vector.map((value) => value / length);
  }
  const size = vectors[0]?.length;
  if (vectors.length !== texts.length || !size || texts.some((_, at) => vectors[at]?.length !== size)) {
    throw new Error("The embeddings server did not return one embedding per text.");
  }
  return vectors;
}

function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(hostname);
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const stop = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}
