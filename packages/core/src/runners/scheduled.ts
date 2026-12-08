// Scheduled work delivered without a model. Meeting prep gathers memory for a meeting, under any provider. While an
// engine (Codex) is selected, reminders and follow-ups come here too: a reminder needs no model, and a follow-up draft
// needs an approval Codex cannot ask for, so both are delivered as plain messages.
import type { Memory, Runner } from "../orchestrator.ts";
import type { RunEvent } from "../types.ts";

export function scheduledRunner(options: { memory: Pick<Memory, "transcript" | "prepareMeeting">; now: () => number }): Runner {
  return async ({ run, kind, signal, onEvent, onText, onMessage }) => {
    const at = options.now();
    const event = (body: object) => onEvent({ runId: run.id, at, ...body } as RunEvent);
    event({ type: "run.started", provider: "opendual:scheduled" });
    const text = run.origin.type === "schedule" && run.origin.kind === "meeting"
      ? run.origin.meeting ? await options.memory.prepareMeeting(run.conversationId, run.origin.meeting, signal) : "This meeting has no details to prepare from."
      : delivery(options.memory, run.id, kind);
    onText(text);
    onMessage({ role: "assistant", content: [{ type: "text", text, citations: null }] });
    event({ type: "run.finished", outcome: "done", steps: 0, outputTokens: 0 });
    return { outcome: "done", added: [], text, steps: 0, outputTokens: 0 };
  };
}

/** A reminder or follow-up as a plain message, from the details at the end of its prompt. */
function delivery(memory: Pick<Memory, "transcript">, runId: string, kind: string | undefined): string {
  const last = memory.transcript(runId).at(-1);
  const prompt = typeof last?.content === "string" ? last.content : "";
  let detail: unknown;
  try {
    detail = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
  } catch { /* an older prompt shape: fall back to generic text */ }
  return kind === "reminder"
    ? `Reminder: ${typeof detail === "string" ? detail : "a reminder you set is due."}`
    : `A follow-up is due: ${detail && typeof detail === "object" ? JSON.stringify(detail) : "a commitment you made."} `
      + "Codex runs cannot ask for your approval, so no draft was written. Choose an API-key provider in Settings for drafted follow-ups.";
}
