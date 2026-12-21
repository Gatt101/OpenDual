import {
  approvalDecisionSchema, approvalsSchema, conversationSchema, conversationsSchema,
  auditSchema, promptPreviewSchema, createGrantSchema, cursorSchema, spendingSchema, evalRunsSchema, standingGrantsSchema,
  createAppRoutineSchema, appRoutinesSchema, createRoutineSchema, routineSchema, routineEnabledSchema, updateRoutineSchema, routineOverviewSchema,
  inboxSchema, counterpartProfileSchema, counterpartProfilesSchema, counterpartTemplatesSchema, counterpartChoiceSchema, createCounterpartSchema, updateCounterpartSchema,
  abilitiesSchema, memoryChangeSchema, ownerProfileSchema, savedFactsSchema, updateConversationSchema, usageSchema,
  codexSignInSchema, codexStatusSchema, createConversationSchema, evalCaseSchema, idSchema, messagesSchema, modelsRequestSchema, modelsSchema,
  runsSchema, sendMessageSchema, settingsSchema, workspaceStatusSchema, type WorkspaceStatus,
} from "@opendual/protocol";
import type { Presence } from "@opendual/protocol/presence";
import { controlResponseSchema, controlResults, type ControlMethod, type ControlResult } from "@opendual/protocol/controls";
import { ownerControls, type PhoneControl } from "@opendual/host/owner-controls";
import { isInside } from "@opendual/host/tools-config";
import { z } from "zod";
import { realpathSync } from "node:fs";
import type { AppsState, FolderStatus } from "../shared/bridge.ts";
import { isOpenAiPage, webLink } from "../shared/web-link.ts";
import type { Credentials } from "./credentials.ts";
import { RemoteHost, remoteInputSchema } from "./remote.ts";
import type { Supervisor } from "./supervisor.ts";

/** Checking an MCP server or an app can take a while; the host has its own, shorter limits. */
const CONTROL_MS = 60_000;

/** The desktop app is an owner presence: it shows replies and answers approvals. */
export const desktopPresence: Presence = { kind: "desktop", name: "Desktop", can: ["text", "owner"] };

export function hostService(supervisor: Supervisor, credentials: Credentials, openExternal: (url: string) => Promise<void>, phone?: PhoneControl) {
  /** This computer's keys, apps, MCP servers, folder and phones. They work without its host, so a broken key can be replaced. */
  const own = ownerControls({
    dataDir: supervisor.dataDirectory, vault: credentials, phone,
    busy: async () => (await (await supervisor.local()).request("/v1/inbox", inboxSchema)).active.length > 0,
    restart: () => supervisor.restartLocal(),
  });
  /** The same controls on the computer the window shows. A server runs them in its own host, on its own keys and data. */
  async function control<M extends ControlMethod>(method: M, ...args: unknown[]): Promise<ControlResult<M>> {
    const server = supervisor.remote;
    if (!server) return own[method](...args);
    const client = await supervisor.client();
    const answer = await client.request("/v1/control", controlResponseSchema, { method, args }, "POST", CONTROL_MS).catch((error: unknown) => {
      if ((error as { status?: unknown }).status !== 404) throw error;
      throw new Error(`OpenDual on ${server.name} is older than this app, so this cannot be set from here yet. Update OpenDual on the server first.`);
    });
    const value = controlResults[method].parse(answer.value) as ControlResult<M>;
    if (answer.restarting) await supervisor.restarted(answer.started);
    return value;
  }
  const folderStatus = (status: WorkspaceStatus): FolderStatus => ({
    ...status, own: !supervisor.remote && status.path !== null && isInside(realpathSync.native(supervisor.dataDirectory), status.path),
  });
  const workspace = async () => folderStatus(await (await supervisor.client()).request("/v1/workspace", workspaceStatusSchema));
  // The list of apps shows even when a server cannot say which are connected.
  const apps = (): Promise<AppsState> => control("apps").catch((error: unknown) => {
    if (!supervisor.remote) throw error;
    return { key: { source: "missing", available: true }, connections: [], error: error instanceof Error ? error.message : "Could not read your apps." };
  });
  return {
    remote: () => supervisor.servers,
    async connectRemote(input: unknown) {
      const { name, target, token } = remoteInputSchema.parse(input);
      const saved = token ?? await RemoteHost.fetchToken(target);
      await supervisor.useRemote((remote) => remote.add({ name, target, token: saved }));
      return supervisor.servers;
    },
    /** A saved server by id, or null for this computer. */
    async switchComputer(id: unknown) {
      const next = z.string().min(1).max(100).nullable().parse(id);
      await supervisor.useRemote((remote) => remote.use(next));
      return supervisor.servers;
    },
    async removeRemote(id: unknown) {
      const gone = z.string().min(1).max(100).parse(id);
      await supervisor.useRemote((remote) => remote.remove(gone));
      return supervisor.servers;
    },
    async list(counterpartId?: unknown) {
      const query = counterpartId === undefined ? "" : `?counterpartId=${idSchema.parse(counterpartId)}`;
      return (await supervisor.client()).request(`/v1/conversations${query}`, conversationsSchema);
    },
    async appRoutines() {
      return (await supervisor.client()).request("/v1/app-routines", appRoutinesSchema);
    },
    async createAppRoutine(input: unknown) {
      return (await supervisor.client()).request("/v1/app-routines", appRoutinesSchema, createAppRoutineSchema.parse(input));
    },
    async enableAppRoutine(id: unknown, enabled: unknown) {
      return (await supervisor.client()).request(`/v1/app-routines/${idSchema.parse(id)}`, appRoutinesSchema,
        routineEnabledSchema.parse({ enabled }), "PUT");
    },
    async routines() {
      return (await supervisor.client()).request("/v1/routines", routineOverviewSchema);
    },
    async schedule(id: unknown, input: unknown) {
      const routine = createRoutineSchema.parse(input);
      return (await supervisor.client()).request(`/v1/conversations/${idSchema.parse(id)}/routines`, routineSchema,
        routine.saves ? routine : { ...routine, draftOnly: true });
    },
    async enableRoutine(id: unknown, enabled: unknown) {
      return (await supervisor.client()).request(`/v1/routines/${idSchema.parse(id)}`, routineSchema,
        routineEnabledSchema.parse({ enabled }), "PUT");
    },
    async updateRoutine(id: unknown, input: unknown) {
      return (await supervisor.client()).request(`/v1/routines/${idSchema.parse(id)}`, routineSchema,
        updateRoutineSchema.parse(input), "PUT");
    },
    async runRoutine(id: unknown) {
      return (await supervisor.client()).request(`/v1/routines/${idSchema.parse(id)}/run`, routineSchema, {}, "POST");
    },
    async deleteRoutine(id: unknown) {
      return (await supervisor.client()).request(`/v1/routines/${idSchema.parse(id)}`, routineSchema, undefined, "DELETE");
    },
    async inbox() {
      return (await supervisor.client()).request("/v1/inbox", inboxSchema);
    },
    async create(title: unknown, counterpartId?: unknown) {
      return (await supervisor.client()).request("/v1/conversations", conversationSchema, createConversationSchema.parse({ title, counterpartId }));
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
    async decide(id: unknown, decision: unknown, choice?: unknown) {
      const event = { type: "approval.answer", approvalId: idSchema.parse(id), ...approvalDecisionSchema.parse({ decision }),
        ...(choice !== undefined && { counterpart: counterpartChoiceSchema.parse(choice) }) } as const;
      return (await supervisor.client()).send(desktopPresence, event);
    },
    async settings() {
      return (await supervisor.client()).request("/v1/settings", settingsSchema);
    },
    async counterparts() {
      return (await supervisor.client()).request("/v1/counterparts", counterpartProfilesSchema);
    },
    async templates() {
      return (await supervisor.client()).request("/v1/counterpart-templates", counterpartTemplatesSchema);
    },
    async createCounterpart(input: unknown) {
      return (await supervisor.client()).request("/v1/counterparts", counterpartProfileSchema, createCounterpartSchema.parse(input), "POST");
    },
    async updateCounterpart(id: unknown, changes: unknown) {
      return (await supervisor.client()).request(`/v1/counterparts/${idSchema.parse(id)}`, counterpartProfileSchema,
        updateCounterpartSchema.parse(changes), "PUT");
    },
    async abilities() {
      return (await supervisor.client()).request("/v1/abilities", abilitiesSchema);
    },
    async usage(id: unknown) {
      return (await supervisor.client()).request(`/v1/counterparts/${idSchema.parse(id)}/usage`, usageSchema);
    },
    async standingGrants(id: unknown) {
      return (await supervisor.client()).request(`/v1/counterparts/${idSchema.parse(id)}/grants`, standingGrantsSchema);
    },
    async allowFolder(id: unknown, input: unknown) {
      return (await supervisor.client()).request(`/v1/counterparts/${idSchema.parse(id)}/grants`, standingGrantsSchema, createGrantSchema.parse(input));
    },
    async revokeGrant(id: unknown) {
      return (await supervisor.client()).request(`/v1/grants/${idSchema.parse(id)}`, standingGrantsSchema, { revoked: true }, "PUT");
    },
    async audit(id: unknown, before?: unknown) {
      const page = before === undefined ? "" : `?before=${cursorSchema.parse(before)}`;
      return (await supervisor.client()).request(`/v1/counterparts/${idSchema.parse(id)}/audit${page}`, auditSchema);
    },
    async prompt(id: unknown) {
      return (await supervisor.client()).request(`/v1/counterparts/${idSchema.parse(id)}/prompt`, promptPreviewSchema);
    },
    async spending() {
      return (await supervisor.client()).request("/v1/spending", spendingSchema);
    },
    async evals() {
      return (await supervisor.client()).request("/v1/evals", evalRunsSchema);
    },
    async reportBadAnswer(runId: unknown) {
      return (await supervisor.client()).request(`/v1/runs/${idSchema.parse(runId)}/eval-case`, evalCaseSchema, {}, "POST");
    },
    async setChatModel(id: unknown, model: unknown) {
      return (await supervisor.client()).request(`/v1/conversations/${idSchema.parse(id)}`, conversationSchema,
        updateConversationSchema.parse({ model }), "PUT");
    },
    async ownerProfile() {
      return (await (await supervisor.client()).request("/v1/owner-profile", ownerProfileSchema)).text;
    },
    async saveOwnerProfile(text: unknown) {
      return (await (await supervisor.client()).request("/v1/owner-profile", ownerProfileSchema, ownerProfileSchema.parse({ text }), "PUT")).text;
    },
    async facts(id: unknown) {
      return (await supervisor.client()).request(`/v1/counterparts/${idSchema.parse(id)}/memory`, savedFactsSchema);
    },
    async changeFact(id: unknown, change: unknown) {
      return (await supervisor.client()).request(`/v1/counterparts/${idSchema.parse(id)}/memory`,
        savedFactsSchema, memoryChangeSchema.parse(change), "PUT");
    },
    workspace,
    /** Makes `path` the project folder. The host restarts to use it, so nothing may be running. */
    async setFolder(path: unknown) {
      if ((await workspace()).path !== path) await control("setFolder", path);
      return workspace();
    },
    /** The folders a server offers. On this computer the owner picks one in a system window instead. */
    folders: () => control("folders"),
    credential: (kind: unknown, baseUrl?: unknown) => control("credential", kind, baseUrl),
    async models(provider: unknown, baseUrl?: unknown) {
      const body = modelsRequestSchema.parse({ provider, baseUrl: baseUrl ?? undefined });
      return (await (await supervisor.client()).request("/v1/models", modelsSchema, body)).models;
    },
    async codexStatus() {
      return (await supervisor.client()).request("/v1/engines/codex", codexStatusSchema);
    },
    async connectChatGpt() {
      const client = await supervisor.client();
      const { url } = await client.request("/v1/engines/codex/sign-in", codexSignInSchema, undefined, "POST");
      try {
        if (!isOpenAiPage(url)) throw new Error("Codex returned an unexpected sign-in address.");
        await openExternal(url);
      } catch (error) {
        await client.request("/v1/engines/codex/sign-in", codexStatusSchema, undefined, "DELETE");
        throw error;
      }
      return client.request("/v1/engines/codex", codexStatusSchema);
    },
    async cancelChatGpt() {
      return (await supervisor.client()).request("/v1/engines/codex/sign-in", codexStatusSchema, undefined, "DELETE");
    },
    async disconnectChatGpt() {
      return (await supervisor.client()).request("/v1/engines/codex", codexStatusSchema, undefined, "DELETE");
    },
    async saveSettings(input: unknown) {
      const value = settingsSchema.parse(input);
      return (await supervisor.client()).request("/v1/settings", settingsSchema, value, "PUT");
    },
    apps,
    searchApps: (query: unknown) => control("searchApps", query),
    /** Opens the app's sign-in page in the owner's browser. */
    async connectApp(slug: unknown) {
      const url = webLink(await control("connectApp", slug));
      if (!url?.startsWith("https://")) throw new Error("Composio returned an unexpected sign-in address.");
      await openExternal(url);
    },
    disconnectApp: (id: unknown) => control("disconnectApp", id),
    appTools: (app: unknown) => control("appTools", app),
    async setAppToolClass(slug: unknown, toolClass: unknown) { await control("setAppToolClass", slug, toolClass); },
    saveAppsKey: (key: unknown) => control("saveAppsKey", key),
    mcpServers: () => control("mcpServers"),
    addMcpServer: (input: unknown) => control("addMcpServer", input),
    removeMcpServer: (name: unknown) => control("removeMcpServer", name),
    saveKey: (kind: unknown, key: unknown, baseUrl?: unknown) => control("saveKey", kind, key, baseUrl),
    phone: () => control("phone"),
    setPhone: (enabled: unknown) => control("setPhone", enabled),
    pairPhone: () => control("pairPhone"),
    revokePhone: (id: unknown) => control("revokePhone", id),
    async cancelPairing(id: unknown) { await control("cancelPairing", id); },
  };
}

export type HostService = ReturnType<typeof hostService>;
