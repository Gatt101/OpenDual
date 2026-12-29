import { attachmentSchema } from "./attachments.ts";
import { appGrantSchema, activitySchema, baseUrlSchema, configuredModelSchema, counterpartChoiceSchema } from "./counterparts.ts";
import { z } from "zod";
export * from "./attachments.ts";
export * from "./browser.ts";
export * from "./counterparts.ts";
export * from "./dual.ts";
export * from "./grants.ts";
export * from "./mascot.ts";
export * from "./providers.ts";
export * from "./records.ts";

export const idSchema = z.uuid();
const timestamp = z.int().nonnegative();
export const cursorSchema = z.int().nonnegative();
export const actionClassSchema = z.enum(["read", "write", "external", "commitment"]);
export const decisionSchema = z.enum(["allow", "ask", "deny"]);
export const outcomeSchema = z.enum([
  "done", "stopped", "refused", "truncated", "max_steps", "budget", "deadline",
  "loop_detected", "tool_error_streak", "provider_error", "provider_unavailable",
]);
export const policyResultSchema = z.enum(["allowed", "denied", "approved", "rejected", "expired", "stopped"]);

const eventFields = { runId: z.string(), at: timestamp };
const toolFields = { callId: z.string(), tool: z.string() };
export const runEventSchema = z.discriminatedUnion("type", [
  z.object({ ...eventFields, type: z.literal("run.started"), provider: z.string() }),
  z.object({ ...eventFields, type: z.literal("model.response"), step: z.int(), stopReason: z.string().nullable(), outputTokens: z.int(), inputTokens: z.int() }),
  z.object({ ...eventFields, ...toolFields, type: z.literal("tool.call"), step: z.int(), input: z.unknown() }),
  z.object({ ...eventFields, ...toolFields, type: z.literal("policy.decision"), actionClass: actionClassSchema, decision: decisionSchema,
    result: policyResultSchema,
    /** The standing permission that answered for the owner. */
    grant: z.string().optional() }),
  z.object({ ...eventFields, ...toolFields, type: z.literal("tool.result"), isError: z.boolean(), ms: z.number(), truncated: z.boolean(),
    /** For a call that failed: whether it may have taken effect all the same. */
    unclear: z.boolean().optional() }),
  z.object({ ...eventFields, type: z.literal("guard.tripped"), guard: outcomeSchema, detail: z.string() }),
  /** A final reply failed a check. `corrected`: it was held back and the model got one more turn; otherwise it was kept. */
  z.object({ ...eventFields, type: z.literal("reply.checked"), check: z.enum(["claimed", "promised", "denied"]), corrected: z.boolean() }),
  z.object({ ...eventFields, type: z.literal("run.finished"), outcome: outcomeSchema, steps: z.int(), outputTokens: z.int(), error: z.string().optional() }),
]);

const chatTitleSchema = z.string().trim().min(1).max(200);
export const createConversationSchema = z.strictObject({
  title: chatTitleSchema.default("New conversation"),
  counterpartId: idSchema.optional(),
});
export const sendMessageSchema = z.strictObject({ text: z.string().trim().min(1).max(16_000) });
export const approvalDecisionSchema = z.strictObject({
  /** `approve_chat` also answers what else would ask in this chat for a while. Only for an approval marked `forChat`. */
  decision: z.enum(["approve", "approve_chat", "reject"]),
});
/** The `grant` of a call that ran because the owner allowed everything in its chat. */
export const CHAT_GRANT = "chat";
export const createRoutineSchema = z.strictObject({
  /** What the owner calls this automation in the Automations list. */
  name: z.string().trim().min(1).max(200).optional(),
  draftOnly: z.literal(true).optional(),
  actions: z.literal(true).optional(),
  /** May use the project folder: saves without asking only where the owner always allows it. */
  saves: z.literal(true).optional(),
  cron: z.string().trim().min(1).max(120),
  timeZone: z.string().trim().min(1).max(100).default("UTC"),
  prompt: sendMessageSchema.shape.text,
});
export const commitmentDetailsSchema = z.strictObject({
  what: z.string().trim().min(1).max(1_000),
  to: z.string().trim().min(1).max(200),
  by: z.iso.datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value))),
});
export type CommitmentDetails = z.infer<typeof commitmentDetailsSchema>;
const occurrenceFields = { id: idSchema, conversationId: idSchema, dueAt: timestamp, prompt: z.string() };
/** A meeting the owner scheduled, so memory can be prepared for it before it starts. */
export const meetingSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  startsAt: timestamp,
  participants: z.array(z.string().trim().min(1).max(120)).max(20),
});
export type Meeting = z.infer<typeof meetingSchema>;
/** A page an automation watches: it says nothing until what the owner asked about changes there. */
export const pageWatchSchema = z.object({
  url: z.string(),
  /** Read in the bot's own browser, because the site shows its content only in one. */
  browser: z.literal(true).optional(),
  checkedAt: timestamp.optional(),
  /** Why the last check could not read the page. */
  problem: z.string().optional(),
});
export const routineSchema = z.discriminatedUnion("kind", [
  z.object({ ...occurrenceFields, kind: z.literal("cron"), name: z.string().optional(), draftOnly: z.literal(true).optional(), actions: z.literal(true).optional(), saves: z.literal(true).optional(), watch: pageWatchSchema.optional(), cron: z.string(), timeZone: z.string(), lastRunId: idSchema.optional(), enabled: z.boolean().optional(), skipReason: z.enum(["archived", "paused", "daily-limit", "previous-active", "counterpart-limit", "host-limit"]).optional() }),
  z.object({ ...occurrenceFields, kind: z.literal("reminder") }),
  z.object({ ...occurrenceFields, kind: z.literal("follow_up"), commitmentId: idSchema }),
  z.object({ ...occurrenceFields, kind: z.literal("meeting"), meeting: meetingSchema }),
]);
/** A commitment whose action ran successfully. Its details are written by the assistant. */
export const commitmentSchema = commitmentDetailsSchema.extend({ id: idSchema, conversationId: idSchema, recordedAt: timestamp });
export const routineEnabledSchema = z.strictObject({ enabled: z.boolean() });
/** What an owner may change about a saved cron automation. At least one field is required. */
export const updateRoutineSchema = z.strictObject({
  name: z.string().trim().min(1).max(200).optional(),
  prompt: sendMessageSchema.shape.text.optional(),
  cron: z.string().trim().min(1).max(120).optional(),
  timeZone: z.string().trim().min(1).max(100).optional(),
  enabled: z.boolean().optional(),
}).refine((value) => Object.values(value).some((field) => field !== undefined), "Nothing to update.");
export type UpdateRoutine = z.infer<typeof updateRoutineSchema>;
export const routinesSchema = z.array(routineSchema);
export const commitmentsSchema = z.array(commitmentSchema);
export type OwnerRoutine = z.infer<typeof routineSchema>;
export type Commitment = z.infer<typeof commitmentSchema>;

export const conversationSchema = z.object({
  id: idSchema, title: z.string(), createdAt: timestamp,
  counterpartId: idSchema.optional(), // Older hosts omit the default Dual.
  /** The model for this chat only, over the counterpart's. */
  model: configuredModelSchema.optional(),
});
/** What is left out stays as it is. A null model goes back to the counterpart's. */
export const updateConversationSchema = z.strictObject({
  title: chatTitleSchema.optional(),
  model: configuredModelSchema.nullable().optional(),
}).refine((value) => Object.values(value).some((field) => field !== undefined), "Nothing to update.");
export const messageSchema = z.object({
  id: z.int().positive(), conversationId: idSchema, runId: idSchema,
  role: z.enum(["user", "assistant"]), text: z.string(), createdAt: timestamp,
  /** What the owner attached, in full, so a client can show it again. Absent on messages without attachments. */
  attachments: z.array(attachmentSchema).optional(),
});
const hostOutcomeSchema = z.union([outcomeSchema, z.enum(["interrupted", "host_error"])]);
export const routineOverviewSchema = z.array(z.object({
  /** Every automation and one-off scheduled run, not just recurring ones. */
  routine: routineSchema,
  conversation: conversationSchema,
  last: z.union([hostOutcomeSchema, z.enum(["queued", "running"])]).nullable(),
  upcoming: z.array(timestamp),
}));
export type RoutineOverview = z.infer<typeof routineOverviewSchema>;
export type CreateRoutine = z.input<typeof createRoutineSchema>;
export const createAppRoutineSchema = z.strictObject({
  conversationId: idSchema, app: z.enum(["gmail", "googlecalendar"]), account: appGrantSchema.shape.account,
  prompt: z.string().trim().min(1).max(2000),
});
export type CreateAppRoutine = z.infer<typeof createAppRoutineSchema>;
export const appRoutineSchema = createAppRoutineSchema.extend({
  id: idSchema, enabled: z.boolean(), counterpartId: idSchema, title: z.string(),
  skipped: z.enum(["archived", "paused", "daily-limit", "previous-active", "counterpart-limit", "host-limit", "unavailable", "access", "model"]).optional(),
  last: z.union([hostOutcomeSchema, z.enum(["queued", "running"])]).nullable(),
});
export const appRoutinesSchema = z.array(appRoutineSchema);
/** After the owner signs in to an app again: what used the account that stopped working uses the new one. */
export const moveAppAccessSchema = z.strictObject({ from: appGrantSchema.shape.account, to: appGrantSchema.shape.account });
export type MoveAppAccess = z.infer<typeof moveAppAccessSchema>;
/** The owner's name for one connected account, so bots and approvals can say which one is used. */
export const nameAppAccountSchema = z.strictObject({ account: appGrantSchema.shape.account, name: appGrantSchema.shape.label.unwrap() });
export type NameAppAccount = z.infer<typeof nameAppAccountSchema>;
export const movedAppAccessSchema = z.object({ bots: z.array(z.string()), automations: z.number(), /** Moved ones now off, since the chat already has one for the account. */ paused: z.number().default(0) });
export type MovedAppAccess = z.infer<typeof movedAppAccessSchema>;
export type AppRoutine = z.infer<typeof appRoutineSchema>;
export const lanes = ["normal", "realtime"] as const;
export type Lane = (typeof lanes)[number];
/** What the owner's Continue button sends. The host finds the request it continues, so this is all it needs. */
export const CONTINUE_TEXT = "Continue where you left off.";
/** Why a run ended at the limit the owner set for a counterpart. */
export const DAILY_LIMIT = "This counterpart reached its daily token limit.";

export const presenceKinds = ["desktop", "phone", "terminal", "voice", "meeting"] as const;
/**
 * What started a run. Only the presence's kind is kept: its name is self-declared and runs go to every presence.
 * Fields marked optional are missing on runs from before origins were recorded.
 */
export const runOriginSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message"), presence: z.enum(presenceKinds).optional() }),
  z.object({ type: z.literal("speech"), presence: z.enum(presenceKinds).optional() }),
  z.object({ type: z.literal("schedule"), kind: z.enum(["cron", "reminder", "follow_up", "meeting"]), routineId: idSchema.optional(), commitmentId: idSchema.optional(),
    meeting: meetingSchema.optional(), draftOnly: z.literal(true).optional(), actions: z.literal(true).optional(), saves: z.literal(true).optional(),
    /** The watched page this is about. */
    page: z.string().optional() }),
  /** Background work a live turn handed off. `meeting` marks work a bot got from a meeting, in a chat of its own. */
  z.object({ type: z.literal("hand_off"), runId: idSchema.optional(), meeting: z.literal(true).optional() }),
  /** A command the bot had left running in the background ended. */
  z.object({ type: z.literal("job") }),
  /** A part of a bigger task, asked for by another bot. `outside`: a stranger's words were in the chat it came from. */
  z.object({ type: z.literal("team"), runId: idSchema, by: z.string(), task: z.string(), outside: z.literal(true).optional() }),
  /** Something happened in a connected app, such as a new email, or a meeting the Dual was in ended. */
  z.object({ type: z.literal("connector"), app: z.string().regex(/^[a-z0-9_-]{1,64}$/), event: z.enum(["new_email", "upcoming_meeting", "meeting_ended"]), routineId: idSchema.optional() }),
]);
export type RunOrigin = z.infer<typeof runOriginSchema>;
/** Whether what someone else wrote or said stays in the chat this run is in: an email, or something asked in a meeting. An app routine's event is left out of later runs. */
export const fromOthers = (origin: RunOrigin): boolean => origin.type === "connector" ? !origin.routineId
  : origin.type === "team" ? origin.outside === true : origin.type === "hand_off" ? origin.meeting === true
    : origin.type === "speech" && origin.presence === "meeting";
export const runSchema = z.object({
  counterpart: z.object({
    id: idSchema, revision: z.int().positive(), name: z.string(),
    provider: z.string(), /** The service's preset id. */ service: z.string().optional(), model: z.string(), runner: z.enum(["agent", "engine", "realtime", "scheduled"]),
  }).optional(),
  id: idSchema, conversationId: idSchema, status: z.enum(["queued", "running", "finished"]),
  lane: z.enum(lanes).default("normal"),
  // An origin this build does not know yet (or none, from an older host) reads as a message rather than failing the run.
  origin: runOriginSchema.catch({ type: "message" }),
  createdAt: timestamp, startedAt: timestamp.nullable(), finishedAt: timestamp.nullable(),
  outcome: hostOutcomeSchema.nullable(), error: z.string().nullable(),
  /** How often the host took this run up again after a restart. */
  resumes: z.int().positive().optional(),
});
export const approvalSchema = z.object({
  counterpart: z.object({ id: idSchema, name: z.string(), workspace: z.string().optional() }).optional(),
  id: idSchema, runId: idSchema, conversationId: idSchema,
  tool: z.string(), actionClass: actionClassSchema, input: z.unknown(),
  status: z.enum(["pending", "approved", "rejected", "expired", "cancelled"]),
  createdAt: timestamp, expiresAt: timestamp, resolvedAt: timestamp.nullable(),
  /** What the owner chose when they approved a proposed counterpart, whose id is this approval's id. */
  choice: counterpartChoiceSchema.optional(),
  /** The owner may answer it for the whole chat, with `approve_chat`. */
  forChat: z.literal(true).optional(),
});
/** Codex is the owner's ChatGPT plan as a model, through their own Codex program and its sign-in, so it takes no API key here. */
export const providerKinds = ["anthropic", "openai-compatible", "codex"] as const;
/** The providers OpenDual stores an API key for. */
export const keyKinds = ["anthropic", "openai-compatible"] as const;
/** The project folder, or null without one, and the chosen folder when it cannot be opened and OpenDual's own stands in. */
export const workspaceStatusSchema = z.object({ path: z.string().nullable(), unavailable: z.string().nullable().default(null) });
export type WorkspaceStatus = z.infer<typeof workspaceStatusSchema>;

/** An IANA time zone this runtime knows, such as Europe/Ljubljana. */
export const timeZoneSchema = z.string().trim().min(1).max(100).refine((zone) => {
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; }
}, "Unknown time zone.");

export const settingsSchema = z.strictObject({
  // Settings saved before providers could be chosen have no provider: they keep Claude.
  provider: z.enum(providerKinds).default("anthropic"),
  /** The API root for an OpenAI-compatible server. Unset means OpenAI itself. */
  baseUrl: baseUrlSchema.optional(),
  /** "default" lets Codex pick its own model. */
  model: z.string().trim().min(1).max(160),
  fastModel: z.string().trim().min(1).max(160).optional(),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]),
  policy: z.strictObject({
    classes: z.strictObject({ read: decisionSchema, write: decisionSchema, external: decisionSchema, commitment: decisionSchema }),
    tools: z.record(z.string().min(1).max(64), decisionSchema).optional(),
    approvalTimeoutMs: z.int().min(1).max(600_000),
  }),
  /**
   * Where memory gets embeddings for search by meaning: any OpenAI-compatible `/embeddings` server, such as OpenAI or a
   * local Ollama. Every fact and conversation summary is sent to it, so the server is always named, never a default.
   * Unset means memory searches by keyword only.
   */
  embeddings: z.strictObject({ baseUrl: baseUrlSchema, model: z.string().trim().min(1).max(160) }).optional(),
  /**
   * Connected apps the host checks every few minutes, outside any run: a meeting on the calendar in the next day gets
   * meeting prep. Off unless turned on. `email` is from before bots had their own setting: the host moves it there.
   */
  watches: z.strictObject({ email: z.boolean().optional(), calendar: z.boolean().optional() }).optional(),
  /** Who the assistant works for, told to the model with every run. */
  owner: z.strictObject({ name: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u, "Use one line of plain text."), timeZone: timeZoneSchema }).optional(),
  /** False while first-run setup is unfinished. Settings saved before setup existed count as set up. */
  setupDone: z.boolean().optional(),
  /** The owner saved their notes in the app, so every counterpart reads them; before that only the default Dual did. Set by the host. */
  ownerNotesShared: z.boolean().optional(),
});

export const conversationsSchema = z.array(conversationSchema);
export const chatSearchQuerySchema = z.string().trim().min(1).max(200);
/** How many chats one search finds at most. */
export const FOUND_CHATS = 20;
/** The chats of every bot that match the owner's search, one entry per chat: matching titles first, then newest first. */
export const foundChatsSchema = z.array(z.object({
  counterpartId: idSchema, conversationId: idSchema, title: z.string(),
  /** When the matching message was said, or when the chat began if only its title matches. */
  at: timestamp,
  /** Plain and matching text in turn, starting with plain. Empty when only the title matches. */
  snippet: z.array(z.string()),
}));
export const messagesSchema = z.array(messageSchema);
export const runsSchema = z.array(runSchema);
export const approvalsSchema = z.array(approvalSchema);
/** Refusals a client can act on differently. A newer host may send codes an older client does not know yet. */
export const errorCodes = ["counterpart-archived", "counterpart-paused", "daily-limit", "workspace-not-allowed", "revision-conflict", "approval-closed", "chat-deleted"] as const;
export type ErrorCode = (typeof errorCodes)[number];
/** What a bot does by itself about new mail: nothing, tell the owner what matters, or also draft the reply. */
export const proactiveLevels = ["off", "tell", "prepare"] as const;
export const proactiveSchema = z.strictObject({
  level: z.enum(proactiveLevels),
  /** What the owner wants to hear about, in their words. Empty means OpenDual's own idea of important. */
  matters: z.string().trim().max(1_000),
  /** Addresses the owner does not want to hear about. */
  muted: z.array(z.string().trim().min(1).max(200)).max(200),
});
export type Proactive = z.infer<typeof proactiveSchema>;
export const proactiveChangeSchema = proactiveSchema.partial();
export type ProactiveChange = z.infer<typeof proactiveChangeSchema>;
export const proactiveOverviewSchema = z.object({
  /** `ready`: it has a Gmail account it may read. */
  bots: z.array(z.object({ ...proactiveSchema.shape, counterpartId: idSchema, ready: z.boolean(), problem: z.string().optional() })),
  /** The owner has Gmail connected and was never asked about this. */
  offer: z.boolean(),
});
export type ProactiveOverview = z.infer<typeof proactiveOverviewSchema>;
/** Something a bot thinks the owner should know now. `text` is a model's sentence about a stranger's email: show it as plain text. */
export const alertSchema = z.object({
  id: idSchema, counterpartId: idSchema, conversationId: idSchema,
  /** The work in its chat that tells the owner about it, so that finishing is not news of its own. */
  runId: idSchema,
  text: z.string(), from: z.string(), at: timestamp, seen: z.boolean(),
  /** Listed only, without a pop-up. */
  quiet: z.literal(true).optional(),
  /** A reply is being drafted in its chat, and later: it is ready. */
  draft: z.literal(true).optional(), drafted: z.literal(true).optional(),
});
export type Alert = z.infer<typeof alertSchema>;
/** What the owner did with an alert: saw it, or does not want to hear from that sender. */
export const alertChangeSchema = z.strictObject({ action: z.enum(["seen", "mute"]) });

/** The Inbox: what waits on the owner or is in progress, and the latest finished work, newest first. */
export const inboxSchema = z.object({
  active: activitySchema,
  recent: z.array(z.object({
    counterpartId: z.uuid(), conversationId: z.uuid(), runId: z.uuid(), title: z.string(),
    outcome: hostOutcomeSchema.nullable(), finishedAt: timestamp,
    /** A spoken answer, such as in a meeting: the owner was there. */
    live: z.literal(true).optional(),
  })),
  /** Newest first. Missing on a host from before there were any. */
  alerts: z.array(alertSchema).optional(),
});
export type Inbox = z.infer<typeof inboxSchema>;
/** Notes about the owner shared with every counterpart (the host's owner.md). */
export const ownerProfileSchema = z.strictObject({ text: z.string().max(32 * 1024) });
export const errorSchema = z.object({ error: z.string(), code: z.string().max(64).optional() });
export const modelsRequestSchema = z.strictObject({ provider: z.enum(providerKinds), baseUrl: settingsSchema.shape.baseUrl });
/** One model a provider offers: its id, the name to show, and whether it is the provider's default. */
export const modelOptionSchema = z.object({ id: z.string(), name: z.string().optional(), isDefault: z.boolean().optional() });
export const modelsSchema = z.object({ models: z.array(modelOptionSchema) });
/** The model services the owner set up, the one in Settings first. `id` is its preset's. */
export const modelServicesSchema = z.array(z.object({ id: z.string(), name: z.string(), provider: z.enum(providerKinds), baseUrl: baseUrlSchema.optional() }));
export type ModelService = z.infer<typeof modelServicesSchema>[number];
/** `signedIn` is the ChatGPT account's email and plan. While `signingIn`, the owner is finishing on OpenAI's page. */
export const codexStatusSchema = z.object({
  found: z.boolean(), signedIn: z.string().nullable(), signingIn: z.boolean(), problem: z.string().nullable(),
  /** What to type on OpenAI's page, when the host runs on a computer whose browser the owner is not using. */
  code: z.string().optional(),
});
export const codexSignInSchema = z.object({ url: z.url() });
export const hostNonceSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const hostIdentitySchema = z.object({ proof: hostNonceSchema });

const streamEventBodySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("harness.event"), event: runEventSchema }),
  z.object({ type: z.literal("text.delta"), delta: z.string() }),
  z.object({ type: z.literal("run.updated"), run: runSchema }),
  z.object({ type: z.literal("approval.updated"), approval: approvalSchema }),
  /** Speak this aloud (presences that can speak). */
  z.object({ type: z.literal("say"), text: z.string() }),
  /** Display this, for example a suggested reply (presences that can show). */
  z.object({ type: z.literal("show"), text: z.string() }),
]);
export const streamEventSchema = z.object({
  seq: cursorSchema, runId: idSchema, conversationId: idSchema, at: timestamp, data: streamEventBodySchema,
});

export type ActionClass = z.infer<typeof actionClassSchema>;
export type Decision = z.infer<typeof decisionSchema>;
export type Outcome = z.infer<typeof outcomeSchema>;
export type RunEvent = z.infer<typeof runEventSchema>;
export type Conversation = z.infer<typeof conversationSchema>;
export type FoundChat = z.infer<typeof foundChatsSchema>[number];
export type TranscriptMessage = z.infer<typeof messageSchema>;
export type Run = z.infer<typeof runSchema>;
export type Approval = z.infer<typeof approvalSchema>;
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>["decision"];
export type Settings = z.infer<typeof settingsSchema>;
export type ProviderKind = (typeof providerKinds)[number];
export type KeyKind = (typeof keyKinds)[number];
export type CodexStatus = z.infer<typeof codexStatusSchema>;
export type ModelOption = z.infer<typeof modelOptionSchema>;
/** Settings as they may be written: the provider can be left out. */
export type SettingsInput = z.input<typeof settingsSchema>;
export type StreamEvent = z.infer<typeof streamEventSchema>;
