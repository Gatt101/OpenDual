import { on } from "node:events";
import { stdout } from "node:process";
import { localConfig, readToken } from "@opendual/host/config";
import { HostError, hostClient } from "@opendual/host-client";
import { dualGroups, statusOf } from "@opendual/conversation";
import {
  activitySchema, approvalSchema, conversationSchema, conversationsSchema, idSchema, messagesSchema, counterpartProfilesSchema, dualStateSchema, DEFAULT_COUNTERPART_ID, streamEventSchema,
  type CounterpartProfile, type Run,
  PROPOSE_COUNTERPART,
} from "@opendual/protocol";
import type { Presence } from "@opendual/protocol/presence";
import { terminalText, type Terminal } from "./terminal.ts";

const presence: Presence = { kind: "terminal", name: "Terminal", can: ["text", "owner"] };

export function connect() {
  const { dataDir, port } = localConfig();
  const start = process.env.OPENDUAL_VPS === "1" ? "See why with: sudo docker compose logs host"
    : process.env.OPENDUAL_SETUP === "npm" ? "Start it first, in another terminal, with: npx opendual" : "Start it with pnpm host.";
  let token: string;
  try {
    token = readToken(dataDir);
  } catch {
    throw new Error(`Could not read the local host token. ${start}`);
  }
  return hostClient(port, token, `Could not verify the local OpenDual host. ${start}`);
}

const activeCounterparts = async (client: ReturnType<typeof hostClient>) =>
  (await client.request("/v1/counterparts", counterpartProfilesSchema)).filter(({ status }) => status === "active");

/** The counterpart the owner named, ignoring case, or by id when two share a name. */
export function pickCounterpart(profiles: CounterpartProfile[], wanted: string): CounterpartProfile {
  const key = wanted.trim().toLowerCase();
  const matches = profiles.filter(({ id, name }) => id === key || name.toLowerCase() === key);
  if (matches.length === 1) return matches[0]!;
  if (matches.length) {
    throw new Error(`More than one counterpart is called ${matches[0]!.name}. Use an ID instead:\n${matches.map(({ id, role }) => `  ${id}  ${role}`).join("\n")}`);
  }
  throw new Error(`No counterpart is called "${wanted}". You have: ${profiles.map(({ name }) => name).join(", ")}.`);
}

export async function listCounterparts(): Promise<void> {
  const client = connect();
  const [profiles, activity] = await Promise.all([activeCounterparts(client), client.request("/v1/activity", activitySchema)]);
  const { dual } = await client.request("/v1/dual", dualStateSchema);
  for (const { key, label, items } of dualGroups(profiles, dual)) {
    if (dual && key !== "dual") stdout.write(terminalText(`\n${label}\n`));
    for (const { id, name, role } of items) {
      const main = id === DEFAULT_COUNTERPART_ID;
      stdout.write(terminalText(`${name}${main ? " (default)" : ""} · ${main && dual ? dual.title : role} · ${statusOf(id, activity).text}\n`));
    }
  }
}

export async function listChats(counterpart?: string): Promise<void> {
  const client = connect();
  const id = counterpart === undefined ? DEFAULT_COUNTERPART_ID : pickCounterpart(await activeCounterparts(client), counterpart).id;
  const chats = await client.request(`/v1/conversations?counterpartId=${encodeURIComponent(id)}`, conversationsSchema);
  for (const chat of chats) stdout.write(terminalText(`${chat.id}  ${chat.title ?? "(untitled)"}
`));
}

export async function hostChat(terminal: Terminal, counterpart?: string, resume?: string): Promise<void> {
  const client = connect();
  // Checked before the first message, so a mistyped name never reaches someone else.
  const chosen = counterpart === undefined ? undefined : pickCounterpart(await activeCounterparts(client), counterpart);
  const name = chosen?.name ?? "dual";
  let conversationId = resume === undefined ? undefined : idSchema.parse(resume);
  if (conversationId) {
    const path = `/v1/conversations/${encodeURIComponent(conversationId)}`;
    await client.request(path, conversationSchema);
    for (const { role, text } of await client.request(`${path}/messages`, messagesSchema)) {
      stdout.write(terminalText(`${role} › ${text}
`));
    }
  }
  for (;;) {
    const text = (await terminal.ask("you › "))?.trim();
    if (text === undefined) return;
    if (!text) continue;
    conversationId ??= (await client.request("/v1/conversations", conversationSchema, chosen ? { counterpartId: chosen.id } : {})).id;
    const stop = new AbortController();
    terminal.onInterrupt(() => stop.abort());
    try {
      const run = await client.send(presence, { type: "owner.message", conversationId, text });
      stdout.write(terminalText(`${name} › `));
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
      if (data.type === "harness.event" && data.event.type === "reply.checked" && data.event.corrected) stdout.write("\n  [Checking that again.]\n");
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
            if (current.counterpart) {
              const { name, workspace } = current.counterpart;
              stdout.write(`\n  ${name}${workspace ? " · " + JSON.stringify(workspace) : ""}`);
            }
            if (current.tool === PROPOSE_COUNTERPART) stdout.write("\n  Allowing this here creates it with no access. Choose what it may use in the desktop app.");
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
