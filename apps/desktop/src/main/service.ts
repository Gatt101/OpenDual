import {
  approvalDecisionSchema, approvalSchema, approvalsSchema, conversationSchema, conversationsSchema,
  createConversationSchema, idSchema, messagesSchema, providerKinds, runSchema, runsSchema, sendMessageSchema, settingsSchema,
} from "@opendual/protocol";
import { DEFAULT_OPENAI_BASE_URL } from "@opendual/core/providers/openai";
import { z } from "zod";
import type { Credentials } from "./credentials.ts";
import type { Supervisor } from "./supervisor.ts";

const secretSchema = z.string().trim().min(1).max(4096).regex(/^\S+$/).nullable();
const kindSchema = z.enum(providerKinds);

export function hostService(supervisor: Supervisor, credentials: Credentials) {
  let keyUpdate: Promise<unknown> = Promise.resolve();
  return {
    async list() {
      return (await supervisor.client()).request("/v1/conversations", conversationsSchema);
    },
    async create(title: unknown) {
      return (await supervisor.client()).request("/v1/conversations", conversationSchema, createConversationSchema.parse({ title }));
    },
    async conversation(id: unknown) {
      const base = `/v1/conversations/${idSchema.parse(id)}`;
      const client = await supervisor.client();
      const [messages, runs, approvals] = await Promise.all([
        client.request(base + "/messages", messagesSchema),
        client.request(base + "/runs", runsSchema),
        client.request(base + "/approvals", approvalsSchema),
      ]);
      return { messages, runs, approvals };
    },
    async send(id: unknown, text: unknown) {
      const path = `/v1/conversations/${idSchema.parse(id)}/messages`;
      return (await supervisor.client()).request(path, runSchema, sendMessageSchema.parse({ text }));
    },
    async stop(id: unknown) {
      return (await supervisor.client()).request(`/v1/runs/${idSchema.parse(id)}/stop`, runSchema, {});
    },
    async decide(id: unknown, decision: unknown) {
      const path = `/v1/approvals/${idSchema.parse(id)}/decision`;
      return (await supervisor.client()).request(path, approvalSchema, approvalDecisionSchema.parse({ decision }));
    },
    async settings() {
      return (await supervisor.client()).request("/v1/settings", settingsSchema);
    },
    credential(kind: unknown) {
      return credentials.info(kindSchema.parse(kind));
    },
    async saveSettings(input: unknown) {
      const value = settingsSchema.parse(input);
      return (await supervisor.client()).request("/v1/settings", settingsSchema, value, "PUT");
    },
    async saveKey(kindInput: unknown, input: unknown, baseUrlInput?: unknown) {
      const kind = kindSchema.parse(kindInput);
      // An OpenAI-compatible key is saved for the server shown in Settings, and the host sends it nowhere else.
      const origin = new URL(settingsSchema.shape.baseUrl.parse(baseUrlInput ?? undefined) ?? DEFAULT_OPENAI_BASE_URL).origin;
      // Zod errors for the password field are replaced with a fixed message before IPC sees them.
      const result = secretSchema.safeParse(input);
      if (!result.success) throw new Error("Use a nonempty API key without spaces.");
      const update = keyUpdate.then(async () => {
        await credentials.save(kind, result.data, origin);
        await supervisor.restart();
        return credentials.info(kind);
      });
      keyUpdate = update.catch(() => {});
      return update;
    },
  };
}

export type HostService = ReturnType<typeof hostService>;
