// A provider that replays scripted model turns, so the harness is tested without a model or an API key.
import { ProviderError, type Message, type Provider, type TurnRequest } from "../core/types.ts";

type FixedTurn =
  | { text?: string; calls?: Array<{ name: string; input: unknown; id?: string }>; stop?: string; outputTokens?: number }
  | { error: string; transient?: boolean };
/** A fixed turn, or a function of the request (to assert on it, wait, or vary the answer). */
export type ScriptedTurn = FixedTurn | ((request: TurnRequest) => Promise<FixedTurn> | FixedTurn);

export const say = (text: string, outputTokens = 10): ScriptedTurn => ({ text, outputTokens });
export const call = (...calls: Array<{ name: string; input: unknown; id?: string }>): ScriptedTurn => ({ calls });

export interface ScriptedProvider extends Provider {
  /** Every request the loop sent, in order. */
  readonly requests: TurnRequest[];
}

export function scriptedProvider(script: ScriptedTurn[]): ScriptedProvider {
  const requests: TurnRequest[] = [];
  let next = 0;
  let ids = 0;
  return {
    id: "scripted",
    requests,
    async turn(request) {
      requests.push({ ...request, messages: [...request.messages] });
      const scripted = script[next++];
      if (!scripted) throw new Error(`script exhausted after ${script.length} turns`);
      const turn = typeof scripted === "function" ? await scripted(request) : scripted;
      if ("error" in turn) throw turn.transient === false ? new ProviderError(turn.error, false) : new Error(turn.error);
      request.onText?.(turn.text ?? "");
      const content = [
        ...(turn.text ? [{ type: "text", text: turn.text, citations: null }] : []),
        ...(turn.calls ?? []).map((c) => ({ type: "tool_use", id: c.id ?? `call_${++ids}`, name: c.name, input: c.input })),
      ];
      const stop = turn.stop ?? (turn.calls?.length ? "tool_use" : "end_turn");
      return {
        id: `msg_${ids}`, type: "message", role: "assistant", model: "scripted", content,
        stop_reason: stop, stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: turn.outputTokens ?? 10 },
      } as unknown as Message;
    },
  };
}
