// Everything the owner's screens ask of a host, whatever carries the question: the desktop app's window or a browser tab.
// Each input is checked here, because it comes from a page.
import {
  browserActionSchema, browserStateSchema, replayPictureSchema, replaySchema, browserViewSchema, approvalDecisionSchema, approvalsSchema, conversationSchema, conversationsSchema, chatSearchQuerySchema, foundChatsSchema,
  auditSchema, promptPreviewSchema, createGrantSchema, cursorSchema, spendingSchema, evalRunsSchema, standingGrantsSchema,
  createAppRoutineSchema, moveAppAccessSchema, movedAppAccessSchema, nameAppAccountSchema, appRoutinesSchema, createRoutineSchema, routineSchema, routineEnabledSchema, updateRoutineSchema, routineOverviewSchema,
  inboxSchema, alertChangeSchema, proactiveChangeSchema, proactiveOverviewSchema, counterpartProfileSchema, counterpartProfilesSchema, counterpartTemplatesSchema, counterpartChoiceSchema, createCounterpartSchema, updateCounterpartSchema,
  abilitiesSchema, dualSchema, dualStateSchema, professionsSchema, setupDualSchema, memoryChangeSchema, ownerProfileSchema, savedFactsSchema, updateConversationSchema, usageSchema,
  codexSignInSchema, codexStatusSchema, createConversationSchema, evalCaseSchema, idSchema, messagesSchema, modelServicesSchema, serviceUsageSchema, teamPartsSchema, modelsRequestSchema, modelsSchema,
  runsSchema, chatMessageSchema, settingsSchema, workspaceStatusSchema, DEFAULT_COUNTERPART_ID, UNPACKED, type WorkspaceStatus,
} from "@opendual/protocol";
import type { ownerControls } from "@opendual/host/owner-controls";
import type { Presence } from "@opendual/protocol/presence";
import { controlResponseSchema, controlResults, startedSchema, type AppsState, type ControlMethod, type ControlResult } from "@opendual/protocol/controls";
import { isOpenAiPage, projectFile, webLink } from "@opendual/protocol/web-link";
import { z } from "zod";
import { HostError, type HostClient } from "./index.ts";

/** Checking an MCP server or an app can take a while; the host has its own, shorter limits. */
const CONTROL_MS = 60_000;
const FILE_MS = 5 * 60_000;
/** Null from a server that is older than what is asked of it. */
const newer = <T>(ask: Promise<T>) => ask.catch((error: unknown) => {
  if (error instanceof HostError && error.status === 404) return null;
  throw error;
});

/** A chat route this server does not have yet. A chat that is gone has a code. */
const olderChats = (what: string) => (error: unknown): never => {
  throw error instanceof HostError && !error.code && (error.status === 404 || error.status === 400)
    ? new Error(`OpenDual on the server is older than this app, so it cannot ${what} chats yet. Update it there first.`) : error;
};

/** Unpacks an attached ZIP in the project folder and says so before its text, since bots get only text with a message. */
export async function withUnpackedZip(client: HostClient, name: string, bytes: Buffer, text: string): Promise<string> {
  try {
    const { folder, files } = await client.request(`/v1/files?${new URLSearchParams({ path: name })}`, z.object({ folder: z.string(), files: z.int() }), bytes, "POST", FILE_MS);
    return `${UNPACKED}${folder}, ${files} ${files === 1 ? "file" : "files"}. Work with them there: pictures, fonts and sound are not in the text below, which can also be cut. If it is a skill to use again, remember this folder.]\n\n${text}`;
  } catch (error) {
    // An older server, or none of it can be saved. The text alone still helps.
    if (error instanceof HostError && (error.status === 404 || text.trim())) return text;
    throw error;
  }
}

/** Opens a project file that a bot linked, from its link. */
export async function linkedFile(client: HostClient, link: unknown) {
  const path = projectFile(link);
  if (!path) throw new Error("That file link does not work.");
  const stream = await client.file(path).catch((error: unknown) => {
    throw error instanceof HostError && error.status === 404 ? new Error("OpenDual on the server is older than this app, so it cannot hand over files yet. Update it there first.") : error;
  });
  return { stream, path, name: path.split("/").at(-1)! };
}

/** Waits until the host answers as another run than `before`. */
export async function hostRestarted(client: () => Promise<HostClient>, before: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const now = await client().then((next) => next.request("/v1/restart", startedSchema)).catch(() => undefined);
    if (now && now.started !== before) return;
  }
  throw new Error("The server's OpenDual did not come back after restarting. On the server, run sudo opendual health, or with Docker, sudo docker compose ps in the folder with compose.yaml.");
}

/** The host the owner's screens show, and what differs between the places that show them. */
export interface ShownHost {
  client(): Promise<HostClient>;
  /** Who the host is told is asking. */
  presence: Presence;
  /** Opens a sign-in page in the owner's browser. */
  openExternal(url: string): Promise<void>;
  /** This computer's own controls, or the name of the server whose host runs them on its own keys and data. */
  controls(): ReturnType<typeof ownerControls> | string;
  /** Waits for the server's host to come back as another run than `before`. */
  restarted(before: string): Promise<void>;
  /** Whether a project folder is still the empty one OpenDual made for itself. */
  isOwnFolder?(path: string): boolean;
}

export function ownerService(host: ShownHost) {
  /** Keys, apps, MCP servers, the folder and phones, on the computer the screens show. */
  async function control<M extends ControlMethod>(method: M, ...args: unknown[]): Promise<ControlResult<M>> {
    const own = host.controls();
    if (typeof own !== "string") return own[method](...args);
    const client = await host.client();
    const answer = await client.request("/v1/control", controlResponseSchema, { method, args }, "POST", CONTROL_MS).catch((error: unknown) => {
      if ((error as { status?: unknown }).status !== 404) throw error;
      throw new Error(`OpenDual on ${own} is older than this app, so this cannot be set from here yet. Update OpenDual on the server first.`);
    });
    const value = controlResults[method].parse(answer.value) as ControlResult<M>;
    if (answer.restarting) await host.restarted(answer.started);
    return value;
  }
  const folderStatus = (status: WorkspaceStatus) => ({ ...status, own: status.path !== null && Boolean(host.isOwnFolder?.(status.path)) });
  const workspace = async () => folderStatus(await (await host.client()).request("/v1/workspace", workspaceStatusSchema));
  // The list of apps shows even when a server cannot say which are connected.
  const apps = (): Promise<AppsState> => control("apps").catch((error: unknown) => {
    if (typeof host.controls() !== "string") throw error;
    return { key: { source: "missing", available: true }, connections: [], error: error instanceof Error ? error.message : "Could not read your apps." };
  });
  return {
    browser: async (id: unknown, after: unknown) => (await host.client()).request(`/v1/browser/${idSchema.parse(id)}?after=${cursorSchema.parse(after)}`, browserViewSchema),
    replay: async (runId: unknown) => (await host.client()).request(`/v1/replays/${idSchema.parse(runId)}`, replaySchema),
    replayPicture: async (runId: unknown, shot: unknown) => (await (await host.client()).request(`/v1/replays/${idSchema.parse(runId)}?shot=${cursorSchema.parse(shot)}`, replayPictureSchema)).jpeg,
    // Opening the browser or a slow page takes longer than most requests.
    browserAct: async (id: unknown, action: unknown) => (await host.client()).request(`/v1/browser/${idSchema.parse(id)}`, browserStateSchema, browserActionSchema.parse(action), "POST", CONTROL_MS),
    async list(counterpartId?: unknown) {
      const query = counterpartId === undefined ? "" : `?counterpartId=${idSchema.parse(counterpartId)}`;
      return (await host.client()).request(`/v1/conversations${query}`, conversationsSchema);
    },
    async searchChats(query: unknown) {
      const found = await newer((await host.client()).request(`/v1/search?${new URLSearchParams({ q: chatSearchQuerySchema.parse(query) })}`, foundChatsSchema));
      if (!found) throw new Error("Update OpenDual on the server to search your chats.");
      return found;
    },
    async appRoutines() {
      return (await host.client()).request("/v1/app-routines", appRoutinesSchema);
    },
    async createAppRoutine(input: unknown) {
      return (await host.client()).request("/v1/app-routines", appRoutinesSchema, createAppRoutineSchema.parse(input));
    },
    async enableAppRoutine(id: unknown, enabled: unknown) {
      return (await host.client()).request(`/v1/app-routines/${idSchema.parse(id)}`, appRoutinesSchema,
        routineEnabledSchema.parse({ enabled }), "PUT");
    },
    async routines() {
      return (await host.client()).request("/v1/routines", routineOverviewSchema);
    },
    async schedule(id: unknown, input: unknown) {
      const routine = createRoutineSchema.parse(input);
      return (await host.client()).request(`/v1/conversations/${idSchema.parse(id)}/routines`, routineSchema,
        routine.saves || routine.actions ? routine : { ...routine, draftOnly: true });
    },
    async enableRoutine(id: unknown, enabled: unknown) {
      return (await host.client()).request(`/v1/routines/${idSchema.parse(id)}`, routineSchema,
        routineEnabledSchema.parse({ enabled }), "PUT");
    },
    async updateRoutine(id: unknown, input: unknown) {
      return (await host.client()).request(`/v1/routines/${idSchema.parse(id)}`, routineSchema,
        updateRoutineSchema.parse(input), "PUT");
    },
    async runRoutine(id: unknown) {
      return (await host.client()).request(`/v1/routines/${idSchema.parse(id)}/run`, routineSchema, {}, "POST");
    },
    async deleteRoutine(id: unknown) {
      return (await host.client()).request(`/v1/routines/${idSchema.parse(id)}`, routineSchema, undefined, "DELETE");
    },
    async inbox() {
      return (await host.client()).request("/v1/inbox", inboxSchema);
    },
    /** The owner saw an alert, or does not want to hear from its sender. */
    async answerAlert(id: unknown, action: unknown) {
      await (await host.client()).request(`/v1/alerts/${idSchema.parse(id)}`, z.null(), alertChangeSchema.parse({ action }), "PUT");
    },
    async proactive() {
      return newer((await host.client()).request("/v1/proactive", proactiveOverviewSchema));
    },
    async setProactive(id: unknown, change: unknown) {
      return (await host.client()).request(`/v1/proactive/${idSchema.parse(id)}`, proactiveOverviewSchema, proactiveChangeSchema.parse(change), "PUT");
    },
    async declineProactive() {
      return (await host.client()).request("/v1/proactive", proactiveOverviewSchema, undefined, "DELETE");
    },
    async create(title: unknown, counterpartId?: unknown) {
      return (await host.client()).request("/v1/conversations", conversationSchema, createConversationSchema.parse({ title, counterpartId }));
    },
    async conversation(id: unknown) {
      const base = `/v1/conversations/${idSchema.parse(id)}`;
      const client = await host.client();
      const [messages, runs, approvals] = await Promise.all([
        client.request(base + "/messages", messagesSchema),
        client.request(base + "/runs", runsSchema),
        client.request(base + "/approvals", approvalsSchema),
      ]);
      return { messages, runs, approvals };
    },
    /** The owner's message, with whatever they attached. The text may be empty when something is attached. */
    async send(id: unknown, text: unknown, attachments?: unknown) {
      const message = chatMessageSchema.parse({ text, attachments: attachments ?? [] });
      const event = { type: "owner.message", conversationId: idSchema.parse(id), ...message } as const;
      return (await host.client()).send(host.presence, event);
    },
    async stop(id: unknown) {
      return (await host.client()).send(host.presence, { type: "run.stop", runId: idSchema.parse(id) });
    },
    async decide(id: unknown, decision: unknown, choice?: unknown) {
      const event = { type: "approval.answer", approvalId: idSchema.parse(id), ...approvalDecisionSchema.parse({ decision }),
        ...(choice !== undefined && { counterpart: counterpartChoiceSchema.parse(choice) }) } as const;
      return (await host.client()).send(host.presence, event);
    },
    async settings() {
      return (await host.client()).request("/v1/settings", settingsSchema);
    },
    async counterparts() {
      return (await host.client()).request("/v1/counterparts", counterpartProfilesSchema);
    },
    async templates() {
      return (await host.client()).request("/v1/counterpart-templates", counterpartTemplatesSchema);
    },
    async dual() {
      try {
        return await (await host.client()).request("/v1/dual", dualStateSchema);
      } catch (error) {
        if (error instanceof HostError && error.status === 404) return null; // a server from before Duals had an identity
        throw error;
      }
    },
    async professions() {
      return (await host.client()).request("/v1/professions", professionsSchema);
    },
    async setUpDual(input: unknown) {
      return (await host.client()).request("/v1/dual/setup", dualStateSchema, setupDualSchema.parse(input));
    },
    async saveDual(dual: unknown) {
      return (await host.client()).request("/v1/dual", dualStateSchema, dualSchema.parse(dual), "PUT");
    },
    async createCounterpart(input: unknown) {
      return (await host.client()).request("/v1/counterparts", counterpartProfileSchema, createCounterpartSchema.parse(input), "POST");
    },
    async updateCounterpart(id: unknown, changes: unknown) {
      return (await host.client()).request(`/v1/counterparts/${idSchema.parse(id)}`, counterpartProfileSchema,
        updateCounterpartSchema.parse(changes), "PUT");
    },
    async abilities() {
      return (await host.client()).request("/v1/abilities", abilitiesSchema);
    },
    async usage(id: unknown) {
      return (await host.client()).request(`/v1/counterparts/${idSchema.parse(id)}/usage`, usageSchema);
    },
    async standingGrants(id: unknown) {
      return (await host.client()).request(`/v1/counterparts/${idSchema.parse(id)}/grants`, standingGrantsSchema);
    },
    async allowFolder(id: unknown, input: unknown) {
      return (await host.client()).request(`/v1/counterparts/${idSchema.parse(id)}/grants`, standingGrantsSchema, createGrantSchema.parse(input));
    },
    async revokeGrant(id: unknown) {
      return (await host.client()).request(`/v1/grants/${idSchema.parse(id)}`, standingGrantsSchema, { revoked: true }, "PUT");
    },
    async audit(id: unknown, before?: unknown) {
      const page = before === undefined ? "" : `?before=${cursorSchema.parse(before)}`;
      return (await host.client()).request(`/v1/counterparts/${idSchema.parse(id)}/audit${page}`, auditSchema);
    },
    async prompt(id: unknown) {
      return (await host.client()).request(`/v1/counterparts/${idSchema.parse(id)}/prompt`, promptPreviewSchema);
    },
    async spending() {
      return (await host.client()).request("/v1/spending", spendingSchema);
    },
    async evals() {
      return (await host.client()).request("/v1/evals", evalRunsSchema);
    },
    async reportBadAnswer(runId: unknown) {
      return (await host.client()).request(`/v1/runs/${idSchema.parse(runId)}/eval-case`, evalCaseSchema, {}, "POST");
    },
    async setChatModel(id: unknown, model: unknown) {
      return (await host.client()).request(`/v1/conversations/${idSchema.parse(id)}`, conversationSchema,
        updateConversationSchema.parse({ model }), "PUT");
    },
    async renameChat(id: unknown, title: unknown) {
      return (await host.client()).request(`/v1/conversations/${idSchema.parse(id)}`, conversationSchema,
        updateConversationSchema.parse({ title }), "PUT").catch(olderChats("rename"));
    },
    async deleteChat(id: unknown) {
      // A long chat takes a while.
      await (await host.client()).request(`/v1/conversations/${idSchema.parse(id)}`, conversationSchema, undefined, "DELETE", CONTROL_MS).catch((error: unknown) => {
        if (error instanceof HostError && error.code === "chat-deleted") return; // from another window or computer
        olderChats("delete")(error);
      });
    },
    /** What a chat's file is made from. The screen that saves it writes it, in the owner's own time zone. */
    async exportChat(id: unknown) {
      const client = await host.client();
      const [chat, state] = await Promise.all([client.request(`/v1/conversations/${idSchema.parse(id)}`, conversationSchema), this.conversation(id)]);
      const profile = await client.request(`/v1/counterparts/${chat.counterpartId ?? DEFAULT_COUNTERPART_ID}`, counterpartProfileSchema);
      return { chat, bot: profile.name, state };
    },
    async ownerProfile() {
      return (await (await host.client()).request("/v1/owner-profile", ownerProfileSchema)).text;
    },
    async saveOwnerProfile(text: unknown) {
      return (await (await host.client()).request("/v1/owner-profile", ownerProfileSchema, ownerProfileSchema.parse({ text }), "PUT")).text;
    },
    async facts(id: unknown) {
      return (await host.client()).request(`/v1/counterparts/${idSchema.parse(id)}/memory`, savedFactsSchema);
    },
    async changeFact(id: unknown, change: unknown) {
      return (await host.client()).request(`/v1/counterparts/${idSchema.parse(id)}/memory`,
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
    modelServices: () => host.client().then((client) => newer(client.request("/v1/services", modelServicesSchema))),
    serviceUsage: (service?: unknown) => {
      const only = service === undefined ? "" : `?service=${encodeURIComponent(z.string().max(100).parse(service))}`;
      return host.client().then((client) => newer(client.request(`/v1/services/usage${only}`, serviceUsageSchema)));
    },
    team: (runId: unknown) => { const id = idSchema.parse(runId); return host.client().then((client) => newer(client.request(`/v1/runs/${id}/team`, teamPartsSchema))); },
    async models(provider: unknown, baseUrl?: unknown) {
      const body = modelsRequestSchema.parse({ provider, baseUrl: baseUrl ?? undefined });
      return (await (await host.client()).request("/v1/models", modelsSchema, body)).models;
    },
    async codexStatus() {
      return (await host.client()).request("/v1/engines/codex", codexStatusSchema);
    },
    async connectChatGpt() {
      const client = await host.client();
      const { url } = await client.request("/v1/engines/codex/sign-in", codexSignInSchema, undefined, "POST");
      try {
        if (!isOpenAiPage(url)) throw new Error("Codex returned an unexpected sign-in address.");
        await host.openExternal(url);
      } catch (error) {
        await client.request("/v1/engines/codex/sign-in", codexStatusSchema, undefined, "DELETE");
        throw error;
      }
      return client.request("/v1/engines/codex", codexStatusSchema);
    },
    async cancelChatGpt() {
      return (await host.client()).request("/v1/engines/codex/sign-in", codexStatusSchema, undefined, "DELETE");
    },
    async disconnectChatGpt() {
      return (await host.client()).request("/v1/engines/codex", codexStatusSchema, undefined, "DELETE");
    },
    async saveSettings(input: unknown) {
      const value = settingsSchema.parse(input);
      return (await host.client()).request("/v1/settings", settingsSchema, value, "PUT");
    },
    apps,
    searchApps: (query: unknown) => control("searchApps", query),
    /**
     * Opens the app's sign-in page in the owner's browser. Answers the accounts there were before, so a new one can be told
     * apart. In one call, because a browser only opens a tab at the click itself.
     */
    async connectApp(slug: unknown) {
      const { connections, error } = await apps();
      if (error) throw new Error(error);
      const url = webLink(await control("connectApp", slug));
      if (!url?.startsWith("https://")) throw new Error("Composio returned an unexpected sign-in address.");
      await host.openExternal(url);
      return connections;
    },
    disconnectApp: (id: unknown) => control("disconnectApp", id),
    async moveAppAccess(input: unknown) {
      return (await host.client()).request("/v1/app-access", movedAppAccessSchema, moveAppAccessSchema.parse(input), "POST");
    },
    async nameAppAccount(input: unknown) {
      await (await host.client()).request("/v1/app-names", z.null(), nameAppAccountSchema.parse(input), "POST").catch((error: unknown) => {
        throw error instanceof HostError && error.status === 404 ? new Error("Update OpenDual on the server to name accounts.") : error;
      });
      return apps();
    },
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
    update: () => control("update"),
    startUpdate: () => control("startUpdate"),
  };
}

export type OwnerService = ReturnType<typeof ownerService>;
