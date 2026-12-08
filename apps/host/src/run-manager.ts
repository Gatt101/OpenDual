// The host's side of running: the adapters the orchestrator in @opendual/core uses (SQLite run queue, clock, ids,
// memory, the Codex process) and the wiring that joins them. Every orchestration decision lives in the orchestrator.
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { Orchestrator, type Memory } from "@opendual/core/orchestrator";
import { agentRunner } from "@opendual/core/runners/agent";
import { codexRunner } from "@opendual/core/runners/codex";
import { realtimeRunner } from "@opendual/core/runners/realtime";
import { scheduledRunner } from "@opendual/core/runners/scheduled";
import type { Tool } from "@opendual/core/tools";
import type { Provider } from "@opendual/core/types";
import type { Settings, StreamEvent } from "@opendual/protocol";
import { startCodex, type CodexCommand } from "./codex.ts";
import { REPLY_STYLE } from "./demo.ts";
import { compactedHistory, meetingPrepText, prepareMeeting, type Embedder } from "./memory.ts";
import { followUpTool } from "./scheduling.ts";
import type { SqliteStore } from "./sqlite-store.ts";

export { INTERRUPTED_NOTE } from "@opendual/core/orchestrator";

interface RunManagerOptions {
  store: SqliteStore;
  settings: () => Settings;
  provider: (settings: Settings) => Provider;
  redactProviderError?: (message: string) => string;
  system: () => string;
  tools: readonly Tool[];
  publish: (event: StreamEvent) => void;
  /** Embeddings for searching memory by meaning, when the owner chose a server for them. */
  embedder?: () => Embedder | undefined;
  /** The owner's Codex, found when first needed, and the workspace a writing Codex run is confined to. */
  codex?: { command: () => Promise<CodexCommand | undefined>; workspace: string | undefined; env?: NodeJS.ProcessEnv };
}

export function runManager(options: RunManagerOptions): Orchestrator {
  const { store, codex } = options;
  const clock = { now: Date.now };
  const memory: Memory = {
    system: options.system,
    history: (runId, provider, request) => compactedHistory(store, runId, provider, request),
    transcript: (runId) => store.modelHistory(runId),
    prepareMeeting: (conversationId, meeting, signal) => prepareMeeting(store.memory, options.embedder?.(), conversationId, meeting, signal, clock.now()),
    meetingPrep: (conversationId) => meetingPrepText(store.memory, conversationId, clock.now()),
  };
  return new Orchestrator({
    store, clock, newId: randomUUID, memory, settings: options.settings, publish: options.publish,
    runners: {
      agent: agentRunner({
        provider: options.provider, memory, tools: options.tools, followUpTools: [followUpTool],
        redactProviderError: options.redactProviderError,
      }),
      realtime: realtimeRunner({ provider: options.provider, memory, redactProviderError: options.redactProviderError }),
      engine: codexRunner({
        memory, replyStyle: REPLY_STYLE, redactError: options.redactProviderError,
        engine: {
          start: async (signal) => {
            const command = await codex?.command();
            return command && startCodex(command, codex?.env ?? process.env, signal);
          },
          workspace: codex?.workspace, scratch: tmpdir(),
          threads: { get: (id) => store.codexThread(id), save: (id, threadId) => store.saveCodexThread(id, threadId) },
        },
      }),
      scheduled: scheduledRunner({ memory, now: clock.now }),
    },
  });
}
