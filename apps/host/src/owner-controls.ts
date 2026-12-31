// The owner's controls over one computer's Dual: keys, apps, MCP servers, the project folder and phones. The desktop
// app runs this for its own host, and a server's host runs the same for itself (POST /v1/control), each with its own data.
import { existsSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DEFAULT_OPENAI_BASE_URL } from "@opendual/core/providers/openai";
import { keyKinds, settingsSchema, type KeyKind } from "@opendual/protocol";
import type { AppsState, ControlMethod, ControlResult, CredentialState, PairingView, PhoneState } from "@opendual/protocol/controls";
import { connectApp, disconnectApp, listAppTools, listConnections, searchApps } from "@opendual/tools/apps";
import { z } from "zod";
import { newestRelease, updateState, type Updater } from "./updates.ts";
import { addServer, appToolClasses, isInside, listServers, removeServer, setAppToolClass, setWorkspaceFolder, usableFolder } from "./tools-config.ts";

/** Where this computer keeps the owner's keys: the system's secure storage on a desktop, a private file on a server. */
export interface KeyVault {
  info(kind: KeyKind, origin: string): Promise<CredentialState>;
  save(kind: KeyKind, key: string | null, origin: string): Promise<void>;
  composio(): Promise<{ state: CredentialState; key?: string; error?: string }>;
  saveComposio(key: string | null): Promise<void>;
  /** Encrypts an MCP token for tools.json. Without it the token is kept there as it is, in a file only OpenDual can read. */
  sealMcpToken?(name: string, url: string, token: string): Promise<string>;
}

export interface PhoneControl {
  state(): Promise<PhoneState>;
  enable(on: boolean): Promise<PhoneState>;
  pair(): Promise<PairingView>;
  revoke(deviceId: string): Promise<PhoneState>;
  cancelPairing(deviceId: string): Promise<void>;
}

export interface OwnerControlOptions {
  dataDir: string;
  vault: KeyVault;
  phone?: PhoneControl;
  updater?: Updater;
  /** On a server: the folder its project folder must be in. MCP servers there are web addresses only, never commands. */
  serverRoot?: string;
  /** Whether a run is going, or waiting for the owner. */
  busy(): Promise<boolean>;
  /** Tools and keys are read when the host starts, so a change to them restarts it. */
  restart(): Promise<unknown>;
}

export type OwnerControls = { [M in ControlMethod]: (...args: unknown[]) => Promise<ControlResult<M>> };

const secretSchema = z.string().trim().min(1).max(4096).regex(/^\S+$/).nullable();
const kindSchema = z.enum(keyKinds);
const deviceSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
/** The origin an OpenAI-compatible key belongs to: the server URL in Settings, or OpenAI's. */
export const keyOrigin = (baseUrl: unknown) => new URL(settingsSchema.shape.baseUrl.parse(baseUrl ?? undefined) ?? DEFAULT_OPENAI_BASE_URL).origin;

function secret(input: unknown, problem: string): string | null {
  // Zod's own errors are replaced, so nothing about a pasted key is ever shown.
  const result = secretSchema.safeParse(input);
  if (!result.success) throw new Error(problem);
  return result.data;
}

export function ownerControls({ dataDir, vault, phone, updater = {}, serverRoot, busy, restart }: OwnerControlOptions): OwnerControls {
  let pending: Promise<unknown> = Promise.resolve();
  /** One change at a time, each followed by the restart that puts it to use. */
  function update<T>(change: () => T | Promise<T>): Promise<T> {
    const next = pending.then(async () => {
      const result = await change();
      await restart();
      return result;
    });
    pending = next.catch(() => {});
    return next;
  }
  const composioKey = async () => {
    const { key, error } = await vault.composio();
    if (!key) throw new Error(error ?? "Add your Composio key first.");
    return key;
  };
  const apps = async (): Promise<AppsState> => {
    const { state, key, error } = await vault.composio();
    if (!key) return { key: state, connections: [], error };
    try {
      return { key: state, connections: await listConnections(key) };
    } catch (cause) {
      return { key: state, connections: [], error: cause instanceof Error ? cause.message : "Could not reach Composio." };
    }
  };
  const phones = () => {
    if (!phone) throw new Error("Phone access is not available here.");
    return phone;
  };
  /** A server's folder may be named by its path or by its name alone, and is made if it is not there yet. */
  const chosenFolder = (path: string) => {
    if (serverRoot === undefined) return usableFolder(dataDir, path);
    const root = realpathSync.native(serverRoot);
    const wanted = resolve(root, path);
    const outside = `Choose a folder in ${serverRoot}.`;
    if (!isInside(root, wanted)) throw new Error(outside);
    if (!existsSync(wanted)) {
      let parent: string;
      try {
        parent = realpathSync.native(dirname(wanted));
      } catch {
        throw new Error("That folder could not be made. Make the folder it goes in first.");
      }
      if (!isInside(root, parent)) throw new Error(outside); // a link that leads out
      try {
        mkdirSync(wanted);
      } catch {
        throw new Error("That folder could not be made.");
      }
    }
    const folder = usableFolder(dataDir, wanted);
    if (!isInside(root, folder)) throw new Error(outside); // a link that leads out
    return folder;
  };
  return {
    credential: async (kind, baseUrl) => vault.info(kindSchema.parse(kind), keyOrigin(baseUrl)),
    async saveKey(kindInput, input, baseUrl) {
      const kind = kindSchema.parse(kindInput);
      // An OpenAI-compatible key is saved for the server shown in Settings, and the host sends it nowhere else.
      const origin = keyOrigin(baseUrl);
      const key = secret(input, "Use a nonempty API key without spaces.");
      await update(() => vault.save(kind, key, origin));
      return vault.info(kind, origin);
    },
    apps,
    /** Saves or removes the Composio key, which gives the Dual (or takes away) the apps tools. */
    async saveAppsKey(input) {
      const key = secret(input, "Use a nonempty key without spaces.");
      if (key !== null) await listConnections(key); // fails with a clear message for a wrong key
      await update(() => vault.saveComposio(key));
      return apps();
    },
    searchApps: async (query) => searchApps(await composioKey(), z.string().max(100).parse(query)),
    connectApp: async (slug) => connectApp(await composioKey(), z.string().parse(slug)),
    async disconnectApp(id) {
      await disconnectApp(await composioKey(), z.string().parse(id));
      return apps();
    },
    /** One connected app's tools, each with the class it runs under. */
    async appTools(app) {
      const key = await composioKey();
      const [tools, chosen] = await Promise.all([listAppTools(key, z.string().parse(app)), appToolClasses(dataDir)]);
      return tools.map((tool) => Object.hasOwn(chosen, tool.slug)
        ? { ...tool, class: chosen[tool.slug]!, chosen: true }
        : { ...tool, class: tool.readOnly ? "read" as const : "external" as const, chosen: false });
    },
    /** Sets (or clears, with null) the owner's class for an app tool. */
    async setAppToolClass(slug, toolClass) {
      await update(() => setAppToolClass(dataDir, slug, toolClass));
      return null;
    },
    mcpServers: () => listServers(dataDir),
    /** Saves a server that answered. */
    async addMcpServer(input) {
      if (serverRoot !== undefined && (input as { command?: unknown } | null)?.command) {
        throw new Error("On a server, add MCP servers by web address.");
      }
      const tools = await update(() => addServer(dataDir, input, vault));
      return { servers: await listServers(dataDir), tools };
    },
    async removeMcpServer(name) {
      await update(() => removeServer(dataDir, name));
      return listServers(dataDir);
    },
    async folders() {
      if (serverRoot === undefined) return [];
      const root = realpathSync.native(serverRoot);
      return [root, ...readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map(({ name }) => join(root, name)).sort()];
    },
    /** Makes `path` the project folder. The restart would cut off work, so nothing may be running. */
    async setFolder(path) {
      const wanted = z.string().trim().min(1).max(4096).parse(path);
      await update(async () => {
        if (await busy()) throw new Error("OpenDual is still working, or waiting for your answer. Finish or stop that first.");
        setWorkspaceFolder(dataDir, chosenFolder(wanted));
      });
      return null;
    },
    phone: async () => phones().state(),
    setPhone: async (enabled) => phones().enable(z.boolean().parse(enabled)),
    pairPhone: async () => phones().pair(),
    revokePhone: async (id) => phones().revoke(deviceSchema.parse(id)),
    async cancelPairing(id) {
      await phones().cancelPairing(deviceSchema.parse(id));
      return null;
    },
    update: () => updateState(updater),
    /** Gets the newest release, whatever the caller says: nothing here names a version. The update ends work under way. */
    async startUpdate() {
      const state = await updateState(updater);
      if (state.running) return state;
      if (!state.button) throw new Error(`OpenDual cannot update itself here.${state.manual ? ` Run: ${state.manual}` : ""}`);
      if (!state.available) throw new Error(state.latest ? "You already have the newest version." : state.problem);
      // A host that does not run has no work to lose, and an update may be what repairs it.
      if (await busy().catch(() => false)) throw new Error("OpenDual is still working, or waiting for your answer. Finish or stop that first.");
      await updater.start!(await newestRelease());
      return updateState(updater);
    },
  };
}
