import type { Approval, ApprovalDecision, CodexStatus, Conversation, KeyKind, ModelOption, ProviderKind, Run, Settings, StreamEvent, WorkspaceStatus } from "@opendual/protocol";
import type { ConversationState } from "@opendual/protocol/companion";
import type { AppConnection, AppInfo, AppTool, AppToolClass } from "@opendual/tools/apps";

export type { ConversationState } from "@opendual/protocol/companion";
export type { AppConnection, AppInfo, AppTool, AppToolClass } from "@opendual/tools/apps";

/** An app tool with the class it runs under: the owner's when `chosen`, else the one Composio suggests. */
export interface AppToolSetting extends AppTool { class: AppToolClass; chosen: boolean }

export interface CredentialState {
  source: "stored" | "environment" | "missing";
  available: boolean;
  /** For a stored OpenAI-compatible key: the only server origin it is sent to. */
  origin?: string;
}

export interface PhoneDevice {
  id: string;
  name: string | null;
  status: "pending" | "paired";
  pairedAt: number | null;
  expiresAt: number | null;
  lastSeenAt: number | null;
}

export interface PhoneState {
  enabled: boolean;
  running: boolean;
  urls: string[];
  devices: PhoneDevice[];
  error: string | null;
}

/** A pairing code to show. The QR modules carry the device key, so this never leaves the desktop. */
export interface PairingView {
  deviceId: string;
  urls: string[];
  expiresAt: number;
  qr: { size: number; dark: boolean[] };
}

export interface AppsState {
  key: CredentialState;
  connections: AppConnection[];
  /** Composio could not be reached, or did not accept the key. */
  error?: string;
}

export interface McpServerInfo {
  name: string;
  /** The web address, or the command line. */
  target: string;
  kind: "url" | "command";
  /** A token is saved for it. */
  signedIn: boolean;
}
export interface McpServerInput { name: string; url?: string; token?: string; command?: string }

/** The local host as the desktop sees it, for the Status screen. */
export interface HostStatus { version: string; running: boolean; error?: string; dataFolder: string }

export type FeedState = "connecting" | "live" | "reconnecting";
export interface FeedStatus { conversationId: string; state: FeedState }

export interface DesktopApi {
  list(): Promise<Conversation[]>;
  create(title: string): Promise<Conversation>;
  conversation(id: string): Promise<ConversationState>;
  send(id: string, text: string): Promise<Run>;
  stop(id: string): Promise<Run>;
  decide(id: string, decision: ApprovalDecision): Promise<Approval>;
  openLink(url: string): Promise<void>;
  workspace(): Promise<WorkspaceStatus>;
  setWorkspaceAccess(mode: WorkspaceStatus["codexSandbox"]): Promise<WorkspaceStatus>;
  openWorkspace(): Promise<void>;
  settings(): Promise<Settings>;
  /** For an OpenAI-compatible provider, the key for the server at `baseUrl`. */
  credential(provider: KeyKind, baseUrl?: string): Promise<CredentialState>;
  /** Model ids the provider offers, as suggestions. */
  models(provider: ProviderKind, baseUrl?: string): Promise<ModelOption[]>;
  codexStatus(): Promise<CodexStatus>;
  saveSettings(value: Settings): Promise<Settings>;
  saveKey(provider: KeyKind, value: string | null, baseUrl?: string): Promise<CredentialState>;
  watch(conversationId: string | null): Promise<void>;
  apps(): Promise<AppsState>;
  saveAppsKey(value: string | null): Promise<AppsState>;
  searchApps(query: string): Promise<AppInfo[]>;
  connectApp(slug: string): Promise<void>;
  disconnectApp(id: string): Promise<AppsState>;
  appTools(app: string): Promise<AppToolSetting[]>;
  setAppToolClass(slug: string, toolClass: AppToolClass | null): Promise<void>;
  mcpServers(): Promise<McpServerInfo[]>;
  addMcpServer(input: McpServerInput): Promise<{ servers: McpServerInfo[]; tools: number }>;
  removeMcpServer(name: string): Promise<McpServerInfo[]>;
  phone(): Promise<PhoneState>;
  setPhone(enabled: boolean): Promise<PhoneState>;
  pairPhone(): Promise<PairingView>;
  revokePhone(deviceId: string): Promise<PhoneState>;
  cancelPairing(deviceId: string): Promise<void>;
  status(): Promise<HostStatus>;
  restartHost(): Promise<HostStatus>;
  openDataFolder(): Promise<void>;
  /** Copies a redacted report for a bug report to the clipboard, and returns it to show. */
  copyDiagnostics(): Promise<string>;
  onEvent(listener: (event: StreamEvent) => void): () => void;
  onStatus(listener: (status: FeedStatus) => void): () => void;
  ready(): void;
}

export const channels = {
  list: "opendual:list",
  create: "opendual:create",
  conversation: "opendual:conversation",
  send: "opendual:send",
  stop: "opendual:stop",
  decide: "opendual:decide",
  openLink: "opendual:open-link",
  workspace: "opendual:workspace",
  setWorkspaceAccess: "opendual:set-workspace-access",
  openWorkspace: "opendual:open-workspace",
  settings: "opendual:settings",
  credential: "opendual:credential",
  models: "opendual:models",
  codexStatus: "opendual:codex-status",
  saveSettings: "opendual:save-settings",
  saveKey: "opendual:save-key",
  watch: "opendual:watch",
  apps: "opendual:apps",
  saveAppsKey: "opendual:save-apps-key",
  searchApps: "opendual:search-apps",
  connectApp: "opendual:connect-app",
  disconnectApp: "opendual:disconnect-app",
  appTools: "opendual:app-tools",
  setAppToolClass: "opendual:set-app-tool-class",
  mcpServers: "opendual:mcp-servers",
  addMcpServer: "opendual:add-mcp-server",
  removeMcpServer: "opendual:remove-mcp-server",
  phone: "opendual:phone",
  setPhone: "opendual:set-phone",
  pairPhone: "opendual:pair-phone",
  revokePhone: "opendual:revoke-phone",
  cancelPairing: "opendual:cancel-pairing",
  status: "opendual:status",
  restartHost: "opendual:restart-host",
  openDataFolder: "opendual:open-data-folder",
  copyDiagnostics: "opendual:copy-diagnostics",
  event: "opendual:event",
  feedStatus: "opendual:feed-status",
  ready: "opendual:ready",
} as const;
