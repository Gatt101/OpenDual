// Puts the OpenAI-compatible provider in front of a scripted one: each scripted turn is served as a chat
// completions stream, and every request the provider sends is checked for a valid tool-call sequence.
import { expect } from "vitest";
import { openaiCompatibleProvider } from "../src/providers/openai.ts";
import type { ScriptedProvider } from "../src/providers/scripted.ts";
import type { Message, TurnRequest } from "../src/types.ts";

const finish: Record<string, string> = { end_turn: "stop", tool_use: "tool_calls", max_tokens: "length", refusal: "content_filter" };

export function throughOpenAI(scripted: ScriptedProvider): ScriptedProvider {
  let pending: TurnRequest | undefined;
  const provider = openaiCompatibleProvider({
    baseUrl: "http://127.0.0.1:9/v1", model: "fake", maxRetries: 0,
    fetch: async (_url, init) => {
      checkToolSequence(JSON.parse(String(init?.body)).messages);
      // The scripted provider sees the original request (tests assert on it) but must not stream text itself.
      const message = await scripted.turn({ ...pending!, onText: undefined });
      if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return new Response(stream(message), { headers: { "content-type": "text/event-stream" } });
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
