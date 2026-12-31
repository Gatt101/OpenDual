import type { Dual, DualState, Profession, SetupDual, ProactiveChange, ProactiveOverview } from "@opendual/protocol";
import type { Approval, ApprovalDecision, Attachment, BrowserAction, BrowserState, BrowserView, Replay, CodexStatus, Conversation, FoundChat, KeyKind, ModelOption, ModelService, ProviderKind, Run, ServiceUsage, TeamPart, Settings, StreamEvent, WorkspaceStatus } from "@opendual/protocol";
import type { Abilities, ConfiguredModel, CounterpartChoice, CounterpartProfile, CounterpartTemplate, CreateCounterpart, AppRoutine, CreateAppRoutine, MoveAppAccess, MovedAppAccess, NameAppAccount, CreateRoutine, OwnerRoutine, RoutineOverview, UpdateRoutine, Inbox, MemoryChange, SavedFact, UpdateCounterpart, Usage, AuditEntry, PromptPreview, EvalRuns, CreateGrant, Spending, StandingGrant, EvalCase } from "@opendual/protocol";
import type { ConversationState } from "@opendual/protocol/companion";
import type { AppsState, AppToolSetting, CredentialState, McpServerInfo, PairingView, PhoneState, UpdateState } from "@opendual/protocol/controls";
import type { AppConnection, AppInfo, AppToolClass } from "@opendual/tools/apps";

export type { ConversationState } from "@opendual/protocol/companion";
export type { AppsState, AppToolSetting, CredentialState, McpServerInfo, PairingView, PhoneState, UpdateState } from "@opendual/protocol/controls";
export type { AppConnection, AppInfo, AppTool, AppToolClass } from "@opendual/tools/apps";

export interface McpServerInput { name: string; url?: string; token?: string; command?: string }

export interface ComputerEntry { id: string; name: string; target: string; port?: number; keyFile?: string }
/** The servers saved here, and the one in use (null: this computer's own host). */
export interface RemoteState { active: string | null; servers: ComputerEntry[] }
/** With `unknownKey`, nothing was saved yet: the owner must accept that fingerprint first (`trust`). */
export type ConnectResult = RemoteState & { unknownKey?: string };
export interface ServerInput { name: string; target: string; token?: string; port?: number; keyFile?: string; trust?: string }

/** The host as the app sees it, for the Status screen. In a browser there is no app with a version of its own. */
export interface HostStatus { version?: string; running: boolean; error?: string; dataFolder: string }

/** The project folder, and whether it is still the empty one OpenDual made for itself. */
export interface FolderStatus extends WorkspaceStatus { own: boolean }

/** Browsers on other computers that show this computer's OpenDual. */
export interface DevicesState {
  enabled: boolean; running: boolean;
  /** What to open on the other computer. Null until Tailscale carries it. */
  address: string | null;
  /** A page where the owner can settle what `error` says. */
  next: { label: string; url: string } | null;
  error: string | null;
  browsers: { id: string; name: string; usedAt: number }[];
}
export interface DeviceCode { code: string; expiresAt: number }

export type FeedState = "connecting" | "live" | "reconnecting";
export interface FeedStatus { conversationId: string; state: FeedState }

/** The chat a notification is about. */
export interface ChatPlace { counterpartId: string; conversationId: string }

export interface DesktopApi {
  list(counterpartId?: string): Promise<Conversation[]>;
  /** The chats of every bot in which this was said, or whose title has it. */
  searchChats(query: string): Promise<FoundChat[]>;
  inbox(): Promise<Inbox>;
  answerAlert(id: string, action: "seen" | "mute"): Promise<void>;
  /** What each bot does by itself. Null on a server from before that. */
  proactive(): Promise<ProactiveOverview | null>;
  setProactive(id: string, change: ProactiveChange): Promise<ProactiveOverview>;
  /** "Not now" to the offer. */
  declineProactive(): Promise<ProactiveOverview>;
  routines(): Promise<RoutineOverview>;
  appRoutines(): Promise<AppRoutine[]>;
  createAppRoutine(input: CreateAppRoutine): Promise<AppRoutine[]>;
  enableAppRoutine(id: string, enabled: boolean): Promise<AppRoutine[]>;
  schedule(id: string, input: CreateRoutine): Promise<OwnerRoutine>;
  enableRoutine(id: string, enabled: boolean): Promise<OwnerRoutine>;
  updateRoutine(id: string, input: UpdateRoutine): Promise<OwnerRoutine>;
  runRoutine(id: string): Promise<OwnerRoutine>;
  deleteRoutine(id: string): Promise<OwnerRoutine>;
  create(title: string, counterpartId?: string): Promise<Conversation>;
  conversation(id: string): Promise<ConversationState>;
  /** `attachments` are the files and pictures the owner added in the composer; the text may be empty with them. */
  send(id: string, text: string, attachments?: Attachment[]): Promise<Run>;
  stop(id: string): Promise<Run>;
  /** `choice` answers a proposed Dual: its name, role and what it may use. */
  decide(id: string, decision: ApprovalDecision, choice?: CounterpartChoice): Promise<Approval>;
  /** Reads text from a document or ZIP the owner picked for a message. */
  readDocument(name: string, bytes: ArrayBuffer): Promise<string>;
  openLink(url: string): Promise<void>;
  /** Hands the owner a project file from a bot's link (project:path). From a server it is downloaded; on this computer its folder opens. */
  openFile(link: string): Promise<void>;
  copyMessage(text: string): Promise<void>;
  /** Saves a reported reply as a redacted, replayed eval case on this computer. */
  reportBadAnswer(runId: string): Promise<EvalCase>;
  workspace(): Promise<FolderStatus>;
  /** On this computer, asks the owner for a folder in a system window. Null when they close it. On a server, uses `path`, one of its own folders. */
  chooseFolder(path?: string): Promise<FolderStatus | null>;
  /** The folders a server offers for its project folder. */
  folders(): Promise<string[]>;
  counterparts(): Promise<CounterpartProfile[]>;
  templates(): Promise<CounterpartTemplate[]>;
  /** Who the owner's Dual is. Null when the host is too old to have one. */
  dual(): Promise<DualState | null>;
  professions(): Promise<Profession[]>;
  setUpDual(input: SetupDual): Promise<DualState>;
  saveDual(dual: Dual): Promise<DualState>;
  createCounterpart(input: CreateCounterpart): Promise<CounterpartProfile>;
  updateCounterpart(id: string, changes: UpdateCounterpart): Promise<CounterpartProfile>;
  /** What this computer can grant a counterpart, besides connected apps. */
  abilities(): Promise<Abilities>;
  usage(id: string): Promise<Usage>;
  /** The folders a counterpart may save in without asking. */
  standingGrants(id: string): Promise<StandingGrant[]>;
  allowFolder(id: string, input: CreateGrant): Promise<StandingGrant[]>;
  revokeGrant(id: string): Promise<StandingGrant[]>;
  /** What a counterpart did beyond reading, newest first; `before` is the last entry's seq. */
  audit(id: string, before?: number): Promise<AuditEntry[]>;
  /** What a counterpart's model is told on a chat turn, section by section. */
  prompt(id: string): Promise<PromptPreview>;
  spending(): Promise<Spending>;
  /** What is left of each AI service. Null on a server from before it could tell. */
  /** Every service, or only the one named. A server from before that could be asked answers with every one. */
  serviceUsage(service?: string): Promise<ServiceUsage[] | null>;
  /** Who does what in a request a bot shared out. Null when the server is older than the app. */
  team(runId: string): Promise<TeamPart[] | null>;
  /** Live behaviour eval runs on this computer, newest first. */
  evals(): Promise<EvalRuns>;
  /** The model for one chat, or null for the counterpart's. */
  setChatModel(id: string, model: ConfiguredModel | null): Promise<Conversation>;
  renameChat(id: string, title: string): Promise<Conversation>;
  /** Deletes a chat with everything in it, for good. Refused while something is going on there. */
  deleteChat(id: string): Promise<void>;
  /** Asks the owner where to save the chat as a Markdown file. */
  exportChat(id: string): Promise<void>;
  /** The notes about the owner shared with every counterpart. */
  ownerProfile(): Promise<string>;
  saveOwnerProfile(text: string): Promise<string>;
  facts(id: string): Promise<SavedFact[]>;
  changeFact(id: string, change: MemoryChange): Promise<SavedFact[]>;
  settings(): Promise<Settings>;
  /** For an OpenAI-compatible provider, the key for the server at `baseUrl`. */
  credential(provider: KeyKind, baseUrl?: string): Promise<CredentialState>;
  /** Model ids the provider offers, as suggestions. */
  models(provider: ProviderKind, baseUrl?: string): Promise<ModelOption[]>;
  /** The services a chat can use, the one in Settings first. Null on a server from before chats could choose one. */
  modelServices(): Promise<ModelService[] | null>;
  codexStatus(): Promise<CodexStatus>;
  /** Opens OpenAI's sign-in page in the browser. The status says when it is done. */
  connectChatGpt(): Promise<CodexStatus>;
  cancelChatGpt(): Promise<CodexStatus>;
  disconnectChatGpt(): Promise<CodexStatus>;
  saveSettings(value: Settings): Promise<Settings>;
  saveKey(provider: KeyKind, value: string | null, baseUrl?: string): Promise<CredentialState>;
  watch(conversationId: string | null): Promise<void>;
  apps(): Promise<AppsState>;
  saveAppsKey(value: string | null): Promise<AppsState>;
  searchApps(query: string): Promise<AppInfo[]>;
  /** Opens the app's sign-in page. Answers the accounts there were before it. */
  connectApp(slug: string): Promise<AppConnection[]>;
  disconnectApp(id: string): Promise<AppsState>;
  /** After signing in again, gives what used the old account the new one. */
  moveAppAccess(input: MoveAppAccess): Promise<MovedAppAccess>;
  /** Names one account, for when an app has several. */
  nameAppAccount(input: NameAppAccount): Promise<AppsState>;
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
  /** The version of the OpenDual shown, and whether a newer one is out. `app` asks about this app itself while it shows a server. */
  update(app?: boolean): Promise<UpdateState>;
  startUpdate(app?: boolean): Promise<UpdateState>;
  devices(): Promise<DevicesState>;
  setDevices(enabled: boolean): Promise<DevicesState>;
  /** A new code that signs one browser in, once. It ends any earlier one. */
  deviceCode(): Promise<DeviceCode>;
  cancelDeviceCode(code: string): Promise<void>;
  signOutDevice(id: string): Promise<DevicesState>;
  remote(): Promise<RemoteState>;
  /** Uses the host on another computer, over SSH. Without a token, reads it from the server with passwordless sudo. */
  connectRemote(input: ServerInput): Promise<ConnectResult>;
  /** Asks for a private key file. Null when the owner cancels. */
  chooseSshKey(): Promise<string | null>;
  /** This app's own SSH key, made the first time. */
  ownSshKey(): Promise<{ keyFile: string; publicKey: string }>;
  /** Switches to a saved server, or with null to this computer. The window reloads onto it. */
  switchComputer(id: string | null): Promise<RemoteState>;
  removeRemote(id: string): Promise<RemoteState>;
  status(): Promise<HostStatus>;
  restartHost(): Promise<HostStatus>;
  openDataFolder(): Promise<void>;
  /** A bot's browser now, with a new picture when it looks different from picture `after`. */
  browser(id: string, after: number): Promise<BrowserView>;
  browserAct(id: string, action: BrowserAction): Promise<BrowserState>;
  /** What a bot did in its browser during a task, and the picture of one step, as JPEG in base64. */
  replay(runId: string): Promise<Replay>;
  replayPicture(runId: string, shot: number): Promise<string | null>;
  /** Opens the folder with what a bot's browser downloaded. Only on this computer. */
  openDownloads(id: string): Promise<void>;
  /** Gives the window buttons and system windows the look chosen for the page. */
  setTheme(theme: "system" | "light" | "dark"): Promise<void>;
  /** Copies a redacted report for a bug report to the clipboard, and returns it to show. */
  copyDiagnostics(): Promise<{ text: string; copied: boolean }>;
  /** Shows a system notification that opens its chat when clicked. Does nothing while the window is in use. */
  notify(news: ChatPlace & { title: string; body: string }): Promise<void>;
  /** Only in a browser tab: whether it may show notifications, and asking the owner, which has to be at a click. */
  browserNotifications?: { state(): "on" | "off" | "blocked"; ask(): Promise<void> };
  /** Only in the installed desktop app: whether it starts when the owner signs in to the computer. Null where it cannot. */
  startsAtLogin?(): Promise<boolean | null>;
  setStartsAtLogin?(on: boolean): Promise<boolean | null>;
  /** The owner clicked a notification. */
  onOpenChat(listener: (chat: ChatPlace) => void): () => void;
  onEvent(listener: (event: StreamEvent) => void): () => void;
  onStatus(listener: (status: FeedStatus) => void): () => void;
  ready(): void;
  /** Only when the screens run in a browser tab: signs this browser out, or every one. */
  signOut?(everywhere: boolean): Promise<void>;
  /** Only in a browser tab: whether OpenDual runs in the desktop app there, rather than on a server. */
  onDesktop?: boolean;
}

export const channels = {
  list: "opendual:list",
  searchChats: "opendual:search-chats",
  create: "opendual:create",
  conversation: "opendual:conversation",
  send: "opendual:send",
  stop: "opendual:stop",
  decide: "opendual:decide",
  openLink: "opendual:open-link",
  workspace: "opendual:workspace",
  chooseFolder: "opendual:choose-folder",
  folders: "opendual:folders",
  counterparts: "opendual:counterparts",
  templates: "opendual:templates",
  dual: "opendual:dual", professions: "opendual:professions", setUpDual: "opendual:set-up-dual", saveDual: "opendual:save-dual",
  inbox: "opendual:inbox",
  answerAlert: "opendual:answer-alert", proactive: "opendual:proactive", setProactive: "opendual:set-proactive", declineProactive: "opendual:decline-proactive",
  startsAtLogin: "opendual:starts-at-login", setStartsAtLogin: "opendual:set-starts-at-login",
  routines: "opendual:routines",
  appRoutines: "opendual:app-routines",
  createAppRoutine: "opendual:create-app-routine",
  enableAppRoutine: "opendual:enable-app-routine",
  schedule: "opendual:schedule",
  enableRoutine: "opendual:enable-routine",
  updateRoutine: "opendual:update-routine",
  runRoutine: "opendual:run-routine",
  deleteRoutine: "opendual:delete-routine",
  createCounterpart: "opendual:create-counterpart",
  updateCounterpart: "opendual:update-counterpart",
  abilities: "opendual:abilities",
  usage: "opendual:usage",
  standingGrants: "opendual:standing-grants",
  allowFolder: "opendual:allow-folder",
  revokeGrant: "opendual:revoke-grant",
  audit: "opendual:audit",
  prompt: "opendual:prompt",
  spending: "opendual:spending",
  serviceUsage: "opendual:service-usage",
  team: "opendual:team",
  evals: "opendual:evals",
  setChatModel: "opendual:set-chat-model",
  renameChat: "opendual:rename-chat", deleteChat: "opendual:delete-chat", exportChat: "opendual:export-chat",
  ownerProfile: "opendual:owner-profile",
  saveOwnerProfile: "opendual:save-owner-profile",
  facts: "opendual:facts",
  changeFact: "opendual:change-fact",
  settings: "opendual:settings",
  credential: "opendual:credential",
  models: "opendual:models",
  modelServices: "opendual:model-services",
  codexStatus: "opendual:codex-status", connectChatGpt: "opendual:connect-chatgpt", cancelChatGpt: "opendual:cancel-chatgpt", disconnectChatGpt: "opendual:disconnect-chatgpt",
  saveSettings: "opendual:save-settings",
  saveKey: "opendual:save-key",
  watch: "opendual:watch",
  apps: "opendual:apps",
  saveAppsKey: "opendual:save-apps-key",
  searchApps: "opendual:search-apps",
  connectApp: "opendual:connect-app",
  disconnectApp: "opendual:disconnect-app",
  moveAppAccess: "opendual:move-app-access",
  nameAppAccount: "opendual:name-app-account",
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
  update: "opendual:update", startUpdate: "opendual:start-update",
  devices: "opendual:devices", setDevices: "opendual:set-devices", deviceCode: "opendual:device-code", cancelDeviceCode: "opendual:cancel-device-code", signOutDevice: "opendual:sign-out-device",
  remote: "opendual:remote", connectRemote: "opendual:connect-remote", chooseSshKey: "opendual:choose-ssh-key", ownSshKey: "opendual:own-ssh-key", switchComputer: "opendual:switch-computer", removeRemote: "opendual:remove-remote",
  status: "opendual:status",
  restartHost: "opendual:restart-host",
  openDataFolder: "opendual:open-data-folder",
  browser: "opendual:browser",
  browserAct: "opendual:browser-act",
  replay: "opendual:replay",
  replayPicture: "opendual:replay-picture",
  openDownloads: "opendual:open-downloads",
  readDocument: "opendual:read-document",
  openFile: "opendual:open-file",
  setTheme: "opendual:set-theme",
  copyDiagnostics: "opendual:copy-diagnostics",
  copyMessage: "opendual:copy-message",
  reportBadAnswer: "opendual:report-bad-answer",
  notify: "opendual:notify",
  openChat: "opendual:open-chat",
  event: "opendual:event",
  feedStatus: "opendual:feed-status",
  ready: "opendual:ready",
} as const;
