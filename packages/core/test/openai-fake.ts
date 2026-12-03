// Puts the OpenAI-compatible provider in front of a scripted one: each scripted turn is served as a chat completions
// stream or a Responses API stream, and every request the provider sends is checked for a valid tool-call sequence.
import { expect } from "vitest";
import { openaiCompatibleProvider } from "../src/providers/openai.ts";
import type { ScriptedProvider } from "../src/providers/scripted.ts";
import type { Message, TurnRequest } from "../src/types.ts";

const finish: Record<string, string> = { end_turn: "stop", tool_use: "tool_calls", max_tokens: "length", refusal: "content_filter" };

export function throughOpenAI(scripted: ScriptedProvider, api: "chat" | "responses" = "chat"): ScriptedProvider {
  let pending: TurnRequest | undefined;
  let turn = 0;
  const provider = openaiCompatibleProvider({
    baseUrl: "http://127.0.0.1:9/v1", model: "fake", maxRetries: 0, api,
    fetch: async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (api === "responses") {
        expect(String(url)).toMatch(/\/responses$/);
        checkResponsesSequence(body.input);
      } else {
        checkToolSequence(body.messages);
      }
      // The scripted provider sees the original request (tests assert on it) but must not stream text itself.
      const message = await scripted.turn({ ...pending!, onText: undefined });
      if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
      const text = api === "responses" ? responsesStream(message, ++turn) : stream(message);
      return new Response(text, { headers: { "content-type": "text/event-stream" } });
    },
  });
  return {
    id: provider.id,
    requests: scripted.requests,
    turn(request) {
      pending = request;
      return provider.turn(request);
    },
  };
}

function stream(message: Message): string {
  const chunks: unknown[] = [];
  for (const block of message.content) {
    // Split text and arguments across chunks, the way real servers stream them.
    if (block.type === "text") {
      for (const part of [block.text.slice(0, 2), block.text.slice(2)].filter(Boolean)) chunks.push({ choices: [{ delta: { content: part } }] });
    }
  }
  message.content.filter((block) => block.type === "tool_use").forEach((block, index) => {
    const args = JSON.stringify(block.input);
    chunks.push({ choices: [{ delta: { tool_calls: [{ index, id: block.id, type: "function", function: { name: block.name, arguments: args.slice(0, 3) } }] } }] });
    chunks.push({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: args.slice(3) } }] } }] });
  });
  chunks.push({ choices: [{ delta: {}, finish_reason: finish[message.stop_reason ?? ""] ?? "stop" }] });
  chunks.push({ choices: [], usage: { prompt_tokens: message.usage.input_tokens, completion_tokens: message.usage.output_tokens } });
  return chunks.map((chunk) => `data: ${JSON.stringify({ id: message.id, ...(chunk as object) })}\n\n`).join("") + "data: [DONE]\n\n";
}

/** A Responses API stream: a reasoning item, text deltas, output items, then response.completed or .incomplete. */
function responsesStream(message: Message, turn: number): string {
  const events: Array<Record<string, unknown>> = [];
  const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
  events.push({ type: "response.output_item.done", item: { type: "reasoning", id: `rs_${turn}`, summary: [], encrypted_content: `secret-${turn}` } });
  if (message.stop_reason === "refusal" && !text) {
    events.push({ type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "refusal", refusal: "No." }] } });
  }
  for (const part of [text.slice(0, 2), text.slice(2)].filter(Boolean)) events.push({ type: "response.output_text.delta", delta: part });
  if (text) {
    events.push({ type: "response.output_item.done", item: { type: "message", role: "assistant", content: [
      { type: message.stop_reason === "refusal" ? "refusal" : "output_text", text, refusal: text },
    ] } });
  }
  for (const block of message.content) {
    if (block.type !== "tool_use") continue;
    events.push({ type: "response.output_item.done", item: { type: "function_call", id: `fc_${block.id}`, call_id: block.id, name: block.name, arguments: JSON.stringify(block.input) } });
  }
  const usage = { input_tokens: message.usage.input_tokens, output_tokens: message.usage.output_tokens };
  const reason = message.stop_reason === "max_tokens" ? "max_output_tokens" : undefined;
  events.push(reason
    ? { type: "response.incomplete", response: { id: `resp_${turn}`, status: "incomplete", incomplete_details: { reason }, usage } }
    : { type: "response.completed", response: { id: `resp_${turn}`, status: "completed", incomplete_details: null, usage } });
  // Real streams name each event on an `event:` line too, which the provider must ignore.
  return events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

/** Every assistant tool call is answered by a `tool` message before anything else is said. */
function checkToolSequence(messages: Array<{ role: string; tool_calls?: Array<{ id: string }>; tool_call_id?: string }>) {
  let open: string[] = [];
  for (const message of messages) {
    if (message.role === "tool") {
      expect(open).toContain(message.tool_call_id);
      open = open.filter((id) => id !== message.tool_call_id);
      continue;
    }
    expect(open, "tool calls left unanswered").toEqual([]);
    open = message.tool_calls?.map((call) => call.id) ?? [];
  }
}

/**
 * Every function_call is answered by its function_call_output before any message, and a call that followed
 * reasoning is sent back with that reasoning item in front of it.
 */
function checkResponsesSequence(input: Array<{ type?: string; role?: string; call_id?: string; encrypted_content?: string }>) {
  let open: string[] = [];
  for (const [index, item] of input.entries()) {
    if (item.type === "function_call") {
      open.push(item.call_id!);
      continue;
    }
    if (item.type === "function_call_output") {
      expect(open).toContain(item.call_id);
      open = open.filter((id) => id !== item.call_id);
      continue;
    }
    if (item.type === "reasoning") {
      expect(item.encrypted_content, "reasoning goes back encrypted").toMatch(/^secret-/);
      expect(input.slice(index + 1).some((next) => next.type === "function_call"), "reasoning precedes a call").toBe(true);
      continue;
    }
    expect(open, "tool calls left unanswered").toEqual([]);
  }
}
