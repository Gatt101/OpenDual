// Any server that speaks OpenAI chat completions: OpenAI, OpenRouter, Ollama, LM Studio. Plain fetch, so the core
// stays portable. Core messages (the Anthropic shape) are translated to chat completions and back.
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
  const endpoint = new URL(`${root.href.replace(/\/+$/, "")}/chat/completions`);
  const send = options.fetch ?? globalThis.fetch;
  const maxRetries = options.maxRetries ?? 2;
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
      body: JSON.stringify(chatRequest(request, options.model, endpoint.hostname === "api.openai.com")),
      // A redirect would re-send the whole conversation to another address (fetch drops only the key), so none is followed.
      redirect: "manual",
    });
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      throw new ProviderError("The provider redirected the request. Set the final server URL in Settings.", false);
    }
    if (!response.ok) throw await httpError(response);
    if (!response.body) throw new Error("The provider sent an empty response.");
    const turn = new TurnBuilder(options.model);
    for await (const chunk of events(response.body, request.signal)) {
      const delta = turn.add(chunk);
      if (delta) {
        onShown();
        request.onText?.(delta);
      }
    }
    // A clean close with no finish_reason is a cut-off answer, not a finished one (or not a chat stream at all).
    if (!turn.finished) throw new Error("The provider closed the stream before finishing the answer.");
    return turn.message();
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
async function* events(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<ChatChunk> {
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
  return status >= 500 || status === 408 || status === 409 || status === 429 ? new Error(message) : new ProviderError(message, false);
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
