// Scheduled reminders and follow-ups while an engine (Codex) is selected. A reminder needs no model, and a follow-up
// draft needs an approval Codex cannot ask for, so both are delivered as plain messages.
import type { Memory, Runner } from "../orchestrator.ts";
import type { RunEvent } from "../types.ts";

export function scheduledRunner(options: { memory: Pick<Memory, "transcript">; now: () => number }): Runner {
  return async ({ run, kind, onEvent, onText, onMessage }) => {
    const last = options.memory.transcript(run.id).at(-1);
    const prompt = typeof last?.content === "string" ? last.content : "";
    let detail: unknown;
    try {
      detail = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
    } catch { /* an older prompt shape: fall back to generic text */ }
    const text = kind === "reminder"
      ? `Reminder: ${typeof detail === "string" ? detail : "a reminder you set is due."}`
      : `A follow-up is due: ${detail && typeof detail === "object" ? JSON.stringify(detail) : "a commitment you made."} `
        + "Codex runs cannot ask for your approval, so no draft was written. Choose an API-key provider in Settings for drafted follow-ups.";
    const at = options.now();
    const event = (body: object) => onEvent({ runId: run.id, at, ...body } as RunEvent);
    event({ type: "run.started", provider: "opendual:scheduled" });
    onText(text);
    onMessage({ role: "assistant", content: [{ type: "text", text, citations: null }] });
    event({ type: "run.finished", outcome: "done", steps: 0, outputTokens: 0 });
    return { outcome: "done", added: [], text, steps: 0, outputTokens: 0 };
  };
}
