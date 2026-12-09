import {
  approvalDecisionSchema, approvalsSchema, conversationSchema, conversationsSchema,
  codexStatusSchema, createConversationSchema, idSchema, keyKinds, messagesSchema, modelsRequestSchema, modelsSchema,
  runsSchema, sendMessageSchema, settingsSchema, workspaceAccessSchema, workspaceStatusSchema,
} from "@opendual/protocol";
import type { Presence } from "@opendual/protocol/presence";
import { DEFAULT_OPENAI_BASE_URL } from "@opendual/core/providers/openai";
import { connectApp, disconnectApp, listAppTools, listConnections, searchApps } from "@opendual/tools/apps";
import { z } from "zod";
import type { AppsState, AppToolSetting } from "../shared/bridge.ts";
import { webLink } from "../shared/web-link.ts";
import type { Credentials } from "./credentials.ts";
import { addServer, appToolClasses, listServers, removeServer, setAppToolClass } from "./tools-config.ts";
import type { Supervisor } from "./supervisor.ts";

const secretSchema = z.string().trim().min(1).max(4096).regex(/^\S+$/).nullable();
const kindSchema = z.enum(keyKinds);
/** The origin an OpenAI-compatible key belongs to: the server URL in Settings, or OpenAI's. */
const originOf = (baseUrl: unknown) => new URL(settingsSchema.shape.baseUrl.parse(baseUrl ?? undefined) ?? DEFAULT_OPENAI_BASE_URL).origin;

/** The desktop app is an owner presence: it shows replies and answers approvals. */
export const desktopPresence: Presence = { kind: "desktop", name: "Desktop", can: ["text", "owner"] };

export function hostService(supervisor: Supervisor, credentials: Credentials, openExternal: (url: string) => Promise<void>) {
  let pendingUpdate: Promise<unknown> = Promise.resolve();
  function updateHost<T>(change: () => T | Promise<T>): Promise<T> {
    const update = pendingUpdate.then(async () => {
      const result = await change();
      await supervisor.restart();
      return result;
    });
    pendingUpdate = update.catch(() => {});
    return update;
  }
  const composioKey = async () => {
    const { key, error } = await credentials.composio();
    if (!key) throw new Error(error ?? "Add your Composio key first.");
    return key;
  };
  const apps = async (): Promise<AppsState> => {
    const { state, key, error } = await credentials.composio();
    if (!key) return { key: state, connections: [], error };
    try {
      return { key: state, connections: await listConnections(key) };
    } catch (error) {
      return { key: state, connections: [], error: error instanceof Error ? error.message : "Could not reach Composio." };
    }
  };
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
      const event = { type: "owner.message", conversationId: idSchema.parse(id), ...sendMessageSchema.parse({ text }) } as const;
      return (await supervisor.client()).send(desktopPresence, event);
    },
    async stop(id: unknown) {
      return (await supervisor.client()).send(desktopPresence, { type: "run.stop", runId: idSchema.parse(id) });
    },
    async decide(id: unknown, decision: unknown) {
      const event = { type: "approval.answer", approvalId: idSchema.parse(id), ...approvalDecisionSchema.parse({ decision }) } as const;
      return (await supervisor.client()).send(desktopPresence, event);
    },
    async settings() {
      return (await supervisor.client()).request("/v1/settings", settingsSchema);
    },
    async workspace() {
      return (await supervisor.client()).request("/v1/workspace", workspaceStatusSchema);
    },
    async setWorkspaceAccess(codexSandbox: unknown) {
      const value = workspaceAccessSchema.parse({ codexSandbox });
      return (await supervisor.client()).request("/v1/workspace", workspaceStatusSchema, value, "PUT");
    },
    credential(kind: unknown, baseUrl?: unknown) {
      return credentials.info(kindSchema.parse(kind), originOf(baseUrl));
    },
    async models(provider: unknown, baseUrl?: unknown) {
      const body = modelsRequestSchema.parse({ provider, baseUrl: baseUrl ?? undefined });
      return (await (await supervisor.client()).request("/v1/models", modelsSchema, body)).models;
    },
    async codexStatus() {
      return (await supervisor.client()).request("/v1/engines/codex", codexStatusSchema);
    },
    async saveSettings(input: unknown) {
      const value = settingsSchema.parse(input);
      return (await supervisor.client()).request("/v1/settings", settingsSchema, value, "PUT");
    },
    apps,
    async searchApps(query: unknown) {
      return searchApps(await composioKey(), z.string().max(100).parse(query));
    },
    /** Opens the app's sign-in page in the owner's browser. */
    async connectApp(slug: unknown) {
      const url = webLink(await connectApp(await composioKey(), z.string().parse(slug)));
      if (!url?.startsWith("https://")) throw new Error("Composio returned an unexpected sign-in address.");
      await openExternal(url);
    },
    async disconnectApp(id: unknown) {
      await disconnectApp(await composioKey(), z.string().parse(id));
      return apps();
    },
    /** One connected app's tools, each with the class it runs under. */
    async appTools(app: unknown): Promise<AppToolSetting[]> {
      const key = await composioKey();
      const [tools, chosen] = await Promise.all([listAppTools(key, z.string().parse(app)), appToolClasses(supervisor.dataDirectory)]);
      return tools.map((tool) => Object.hasOwn(chosen, tool.slug)
        ? { ...tool, class: chosen[tool.slug]!, chosen: true }
        : { ...tool, class: tool.readOnly ? "read" : "external", chosen: false });
    },
    /** Sets (or clears, with null) the owner's class for an app tool. The host restarts to use it. */
    async setAppToolClass(slug: unknown, toolClass: unknown) {
      await updateHost(() => setAppToolClass(supervisor.dataDirectory, slug, toolClass));
    },
    /** Saves or removes the Composio key. The host restarts so the Dual gets (or loses) the apps tools. */
    async saveAppsKey(input: unknown) {
      const result = secretSchema.safeParse(input);
      if (!result.success) throw new Error("Use a nonempty key without spaces.");
      if (result.data !== null) await listConnections(result.data); // fails with a clear message for a wrong key
      await updateHost(() => credentials.saveComposio(result.data));
      return apps();
    },
    mcpServers() {
      return listServers(supervisor.dataDirectory);
    },
    /** Saves a server that answered, then restarts the host so the Dual gets its tools. */
    async addMcpServer(input: unknown) {
      const tools = await updateHost(() => addServer(supervisor.dataDirectory, input, credentials));
      return { servers: await listServers(supervisor.dataDirectory), tools };
    },
    async removeMcpServer(name: unknown) {
      await updateHost(() => removeServer(supervisor.dataDirectory, name));
      return listServers(supervisor.dataDirectory);
    },
    async saveKey(kindInput: unknown, input: unknown, baseUrlInput?: unknown) {
      const kind = kindSchema.parse(kindInput);
      // An OpenAI-compatible key is saved for the server shown in Settings, and the host sends it nowhere else.
      const origin = originOf(baseUrlInput);
      // Zod errors for the password field are replaced with a fixed message before IPC sees them.
      const result = secretSchema.safeParse(input);
      if (!result.success) throw new Error("Use a nonempty API key without spaces.");
      await updateHost(() => credentials.save(kind, result.data, origin));
      return credentials.info(kind, origin);
    },
  };
}

export type HostService = ReturnType<typeof hostService>;
