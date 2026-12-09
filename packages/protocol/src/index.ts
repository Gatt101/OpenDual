import { z } from "zod";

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
    result: policyResultSchema }),
  z.object({ ...eventFields, ...toolFields, type: z.literal("tool.result"), isError: z.boolean(), ms: z.number(), truncated: z.boolean() }),
  z.object({ ...eventFields, type: z.literal("guard.tripped"), guard: outcomeSchema, detail: z.string() }),
  z.object({ ...eventFields, type: z.literal("run.finished"), outcome: outcomeSchema, steps: z.int(), outputTokens: z.int(), error: z.string().optional() }),
]);

export const createConversationSchema = z.strictObject({ title: z.string().trim().min(1).max(200).default("New conversation") });
export const sendMessageSchema = z.strictObject({ text: z.string().trim().min(1).max(16_000) });
export const approvalDecisionSchema = z.strictObject({ decision: z.enum(["approve", "reject"]) });
export const createRoutineSchema = z.strictObject({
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
export const routineSchema = z.discriminatedUnion("kind", [
  z.object({ ...occurrenceFields, kind: z.literal("cron"), cron: z.string(), timeZone: z.string(), lastRunId: idSchema.optional() }),
  z.object({ ...occurrenceFields, kind: z.literal("reminder") }),
  z.object({ ...occurrenceFields, kind: z.literal("follow_up"), commitmentId: idSchema }),
  z.object({ ...occurrenceFields, kind: z.literal("meeting"), meeting: meetingSchema }),
]);
/** A commitment whose action ran successfully. Its details are written by the assistant. */
export const commitmentSchema = commitmentDetailsSchema.extend({ id: idSchema, conversationId: idSchema, recordedAt: timestamp });
export const routinesSchema = z.array(routineSchema);
export const commitmentsSchema = z.array(commitmentSchema);
export type OwnerRoutine = z.infer<typeof routineSchema>;
export type Commitment = z.infer<typeof commitmentSchema>;

export const conversationSchema = z.object({ id: idSchema, title: z.string(), createdAt: timestamp });
export const messageSchema = z.object({
  id: z.int().positive(), conversationId: idSchema, runId: idSchema,
  role: z.enum(["user", "assistant"]), text: z.string(), createdAt: timestamp,
});
const hostOutcomeSchema = z.union([outcomeSchema, z.enum(["interrupted", "host_error"])]);
export const lanes = ["normal", "realtime"] as const;
export type Lane = (typeof lanes)[number];
export const presenceKinds = ["desktop", "phone", "terminal", "voice", "meeting"] as const;
/**
 * What started a run. Only the presence's kind is kept: its name is self-declared and runs go to every presence.
 * Fields marked optional are missing on runs from before origins were recorded.
 */
export const runOriginSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message"), presence: z.enum(presenceKinds).optional() }),
  z.object({ type: z.literal("speech"), presence: z.enum(presenceKinds).optional() }),
  z.object({ type: z.literal("schedule"), kind: z.enum(["cron", "reminder", "follow_up", "meeting"]), routineId: idSchema.optional(), commitmentId: idSchema.optional(),
    meeting: meetingSchema.optional() }),
  /** Background work a live turn handed off. */
  z.object({ type: z.literal("hand_off"), runId: idSchema.optional() }),
  /** Something happened in a connected app, such as a new email. */
  z.object({ type: z.literal("connector"), app: z.string().regex(/^[a-z0-9_-]{1,64}$/), event: z.enum(["new_email"]) }),
]);
export type RunOrigin = z.infer<typeof runOriginSchema>;
export const runSchema = z.object({
  id: idSchema, conversationId: idSchema, status: z.enum(["queued", "running", "finished"]),
  lane: z.enum(lanes).default("normal"),
  // An origin this build does not know yet (or none, from an older host) reads as a message rather than failing the run.
  origin: runOriginSchema.catch({ type: "message" }),
  createdAt: timestamp, startedAt: timestamp.nullable(), finishedAt: timestamp.nullable(),
  outcome: hostOutcomeSchema.nullable(), error: z.string().nullable(),
});
export const approvalSchema = z.object({
  id: idSchema, runId: idSchema, conversationId: idSchema,
  tool: z.string(), actionClass: actionClassSchema, input: z.unknown(),
  status: z.enum(["pending", "approved", "rejected", "expired", "cancelled"]),
  createdAt: timestamp, expiresAt: timestamp, resolvedAt: timestamp.nullable(),
});
/** Codex runs the owner's own Codex program with its own sign-in (a ChatGPT plan), so it takes no API key here. */
export const providerKinds = ["anthropic", "openai-compatible", "codex"] as const;
/** The providers OpenDual stores an API key for. */
export const keyKinds = ["anthropic", "openai-compatible"] as const;
export const codexSandboxSchema = z.enum(["read-only", "workspace-write"]);
export const workspaceAccessSchema = z.strictObject({ codexSandbox: codexSandboxSchema });
export const workspaceStatusSchema = workspaceAccessSchema.extend({ path: z.string().nullable(), provider: z.enum(providerKinds) });
export type WorkspaceStatus = z.infer<typeof workspaceStatusSchema>;

const baseUrlSchema = z.url({ protocol: /^https?$/ }).max(2048)
  .refine((url) => { const parsed = new URL(url); return !parsed.username && !parsed.password; }, "Put credentials in the API key, not the URL.");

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
  /** What a Codex run may change: nothing, or files inside the tools.json workspace. */
  codexSandbox: codexSandboxSchema.default("read-only"),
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
   * Connected apps the host checks every few minutes, outside any run: a new email starts a run, and a meeting on the
   * calendar in the next day gets meeting prep. Off unless turned on.
   */
  watches: z.strictObject({ email: z.boolean().optional(), calendar: z.boolean().optional() }).optional(),
  /** Who the assistant works for, told to the model with every run. */
  owner: z.strictObject({ name: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u, "Use one line of plain text."), timeZone: timeZoneSchema }).optional(),
  /** False while first-run setup is unfinished. Settings saved before setup existed count as set up. */
  setupDone: z.boolean().optional(),
});

export const conversationsSchema = z.array(conversationSchema);
export const messagesSchema = z.array(messageSchema);
export const runsSchema = z.array(runSchema);
export const approvalsSchema = z.array(approvalSchema);
export const errorSchema = z.object({ error: z.string() });
export const modelsRequestSchema = z.strictObject({ provider: z.enum(providerKinds), baseUrl: settingsSchema.shape.baseUrl });
/** One model a provider offers: its id, the name to show, and whether it is the provider's default. */
export const modelOptionSchema = z.object({ id: z.string(), name: z.string().optional(), isDefault: z.boolean().optional() });
export const modelsSchema = z.object({ models: z.array(modelOptionSchema) });
export const codexStatusSchema = z.object({ found: z.boolean(), signedIn: z.string().nullable() });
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
