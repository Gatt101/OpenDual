import { on } from "node:events";
import { stdout } from "node:process";
import { localConfig, readToken } from "@opendual/host/config";
import { HostError, hostClient } from "@opendual/host-client";
import { approvalSchema, conversationSchema, streamEventSchema, type Run } from "@opendual/protocol";
import type { Presence } from "@opendual/protocol/presence";
import { terminalText, type Terminal } from "./terminal.ts";

const presence: Presence = { kind: "terminal", name: "Terminal", can: ["text", "owner"] };

export async function hostChat(terminal: Terminal): Promise<void> {
  const { dataDir, port } = localConfig();
  let token: string;
  try {
    token = readToken(dataDir);
  } catch {
    throw new Error("Could not read the local host token. Start the host with pnpm host.");
  }
  const client = hostClient(port, token, "Could not verify the local OpenDual host. Start it with pnpm host.");
  let conversationId: string | undefined;
  for (;;) {
    const text = (await terminal.ask("you › "))?.trim();
    if (text === undefined) return;
    if (!text) continue;
    conversationId ??= (await client.request("/v1/conversations", conversationSchema, {})).id;
    const stop = new AbortController();
    terminal.onInterrupt(() => stop.abort());
    try {
      const run = await client.send(presence, { type: "owner.message", conversationId, text });
      stdout.write("dual › ");
      await watchRun(client, terminal, run, stop.signal);
    } finally {
      terminal.onInterrupt();
    }
  }
}

async function watchRun(client: ReturnType<typeof hostClient>, terminal: Terminal, run: Run, signal: AbortSignal): Promise<void> {
  const socket = await client.stream({ conversationId: run.conversationId, runId: run.id, presence });
  let pending: { id: string; controller: AbortController } | undefined;
  const stopRun = () => {
    pending?.controller.abort();
    void client.send(presence, { type: "run.stop", runId: run.id }).catch(() => {
      stdout.write("\n  [Could not stop the run.]\n");
    });
  };
  if (signal.aborted) stopRun();
  else signal.addEventListener("abort", stopRun, { once: true });
  try {
    for await (const [raw] of on(socket, "message", { close: ["close"] })) {
      const { data } = streamEventSchema.parse(JSON.parse(String(raw)));
      if (data.type === "text.delta") stdout.write(terminalText(data.delta));
      if (data.type === "approval.updated") {
        const { approval } = data;
        if (approval.status === "pending" && !signal.aborted) {
          pending?.controller.abort();
          const controller = new AbortController();
          pending = { id: approval.id, controller };
          void (async () => {
            const path = `/v1/approvals/${approval.id}`;
            const current = await client.request(path, approvalSchema);
            if (current.status !== "pending" || controller.signal.aborted) return;
            const answer = await terminal.ask(`\n  allow ${current.tool} (${current.actionClass}) ${JSON.stringify(current.input)}? [y/N] `, {
              signal: controller.signal, fresh: true,
            });
            if (answer === null || controller.signal.aborted) return;
            const decision = answer.trim().toLowerCase() === "y" ? "approve" : "reject";
            await client.send(presence, { type: "approval.answer", approvalId: approval.id, decision });
          })().catch((error: unknown) => {
            if (!controller.signal.aborted && !(error instanceof HostError && error.status === 409)) {
              stdout.write("\n  [Could not submit the approval response.]\n");
            }
          });
        } else if (pending?.id === approval.id) {
          pending.controller.abort();
          pending = undefined;
        }
      }
      if (data.type === "run.updated" && data.run.status === "finished") {
        const { outcome, error } = data.run;
        stdout.write(outcome === "done" ? "\n\n" : terminalText(`\n  [${outcome}${error ? `: ${error}` : ""}]\n\n`));
        return;
      }
    }
    throw new Error("The local host stream disconnected before the run finished.");
  } finally {
    pending?.controller.abort();
    signal.removeEventListener("abort", stopRun);
    socket.close();
  }
}
