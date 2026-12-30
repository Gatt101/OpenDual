// What a paired phone may ask the companion, and what it gets back. These are the decrypted payloads; on the wire
// every one travels sealed (see @opendual/secure-channel). The request union is the companion's whole allowlist:
// settings, keys and tool configuration have no operation at all. Connecting an app only opens the app's own sign-in.
import { z } from "zod";
import { areaSchema, dualSchema, phoneSetupSchema, professionsSchema } from "./dual.ts";
import { withChatMessage } from "./attachments.ts";
import { activitySchema, appGrantSchema, configuredModelSchema, counterpartAvatarSchema, counterpartProfileSchema, counterpartTemplateSchema, memoryChangeSchema, savedFactsSchema, teamPartsSchema, usageSchema } from "./counterparts.ts";
import { appConnectionSchema, catalogSlugSchema, signInPageSchema } from "./connect.ts";
import { auditSchema, serviceUsageSchema } from "./records.ts";
import {
  approvalDecisionSchema, approvalsSchema, conversationSchema, cursorSchema, idSchema,
  messagesSchema, runSchema, runsSchema, approvalSchema, streamEventSchema,
  alertChangeSchema, appRoutineSchema, createRoutineSchema, inboxSchema, modelOptionSchema, ownerProfileSchema, proactiveChangeSchema, proactiveOverviewSchema, routineOverviewSchema, updateRoutineSchema,
} from "./index.ts";

const sealed = {
  t: z.number(),
  id: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
};

/** What a phone may change about a bot. Like setup, it has no field for access: that is only ever chosen at the computer. */
const { name, role, style, responsibilities, color, areaId, paused, status } = counterpartProfileSchema.shape;
const [preset, , mascot] = counterpartAvatarSchema.options;
/** A picture of the owner's own is only ever chosen at the computer. */
const avatar = z.discriminatedUnion("kind", [preset, mascot]).optional();

const serviceId = z.string().regex(/^[a-z0-9-]{1,40}$/);

export const companionRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ ...sealed, op: z.literal("pair"), name: z.string().trim().min(1).max(60) }),
  z.strictObject({ ...sealed, op: z.literal("counterparts") }),
  // Without a counterpartId both mean the default Dual, as they did before phones knew about counterparts. A desktop
  // from then refuses the field, so a phone sends it only for a counterpart that `counterparts` named.
  z.strictObject({ ...sealed, op: z.literal("conversations"), counterpartId: idSchema.optional() }),
  z.strictObject({
    ...sealed, op: z.literal("createConversation"), title: z.string().trim().min(1).max(200).optional(), counterpartId: idSchema.optional(),
  }),
  // What a phone can choose from when nobody has set up the Dual, and the one call that saves it. The bots have no
  // field for access: files, apps, keys and the web are only ever turned on at the computer.
  z.strictObject({ ...sealed, op: z.literal("setupChoices") }),
  z.strictObject({ ...sealed, op: z.literal("setUpDual"), ...phoneSetupSchema.shape }),
  z.strictObject({ ...sealed, op: z.literal("conversation"), conversationId: idSchema }),
  withChatMessage({ ...sealed, op: z.literal("send"), conversationId: idSchema }),
  z.strictObject({ ...sealed, op: z.literal("stop"), runId: idSchema }),
  z.strictObject({ ...sealed, op: z.literal("decide"), approvalId: idSchema, decision: approvalDecisionSchema.shape.decision }),
  z.strictObject({ ...sealed, op: z.literal("bot"), counterpartId: idSchema }),
  z.strictObject({ ...sealed, op: z.literal("archivedBots") }),
  z.strictObject({
    ...sealed, op: z.literal("changeBot"), counterpartId: idSchema, revision: counterpartProfileSchema.shape.revision,
    ...z.strictObject({ name, role, style, responsibilities, color, avatar, areaId, paused, status }).partial().shape,
  }),
  // The phone picks the id, so a create sent again after a lost answer finds the same bot.
  z.strictObject({
    ...sealed, op: z.literal("createBot"), counterpartId: idSchema, templateId: counterpartTemplateSchema.shape.id, name,
    ...z.strictObject({ role, responsibilities, areaId }).partial().shape,
  }),
  z.strictObject({ ...sealed, op: z.literal("memory"), counterpartId: idSchema }),
  // Sharing a fact with another bot is chosen at the computer, beside what each bot may use.
  z.strictObject({ ...sealed, op: z.literal("changeMemory"), counterpartId: idSchema, action: z.enum(["forget", "pin", "unpin"]), factId: memoryChangeSchema.options[0].shape.factId }),
  z.strictObject({ ...sealed, op: z.literal("actions"), counterpartId: idSchema, before: cursorSchema.optional() }),
  z.strictObject({ ...sealed, op: z.literal("ownerNotes") }),
  z.strictObject({ ...sealed, op: z.literal("saveOwnerNotes"), ...ownerProfileSchema.shape }),
  // Among the services set up at the computer, by id. Adding one, its address and its key have no operation.
  z.strictObject({ ...sealed, op: z.literal("chatModel"), conversationId: idSchema }),
  z.strictObject({ ...sealed, op: z.literal("modelServices") }),
  z.strictObject({ ...sealed, op: z.literal("serviceModels"), service: serviceId }),
  z.strictObject({ ...sealed, op: z.literal("setChatModel"), conversationId: idSchema, choice: z.strictObject({ service: serviceId, modelId: configuredModelSchema.shape.modelId }).nullable() }),
  // What is left of each service, by name. Its address and its key stay on the computer.
  // With a chat, only the service that answers there. A computer from before that refuses the field.
  z.strictObject({ ...sealed, op: z.literal("usage"), conversationId: idSchema.optional() }),
  // Who does what in a request a bot shared out.
  z.strictObject({ ...sealed, op: z.literal("team"), runId: idSchema }),
  z.strictObject({ ...sealed, op: z.literal("inbox") }),
  z.strictObject({ ...sealed, op: z.literal("answerAlert"), alertId: idSchema, ...alertChangeSchema.shape }),
  z.strictObject({ ...sealed, op: z.literal("proactive") }),
  // Which of the bot's accounts it may read is still only chosen at the computer.
  z.strictObject({ ...sealed, op: z.literal("setProactive"), counterpartId: idSchema, ...proactiveChangeSchema.shape }),
  z.strictObject({ ...sealed, op: z.literal("declineProactive") }),
  // An app a bot offered to connect. Letting any bot but the default Dual use it is still chosen at the computer.
  z.strictObject({ ...sealed, op: z.literal("appConnection"), app: catalogSlugSchema, counterpartId: idSchema }),
  z.strictObject({ ...sealed, op: z.literal("connectApp"), app: catalogSlugSchema }),
  z.strictObject({ ...sealed, op: z.literal("automations") }),
  // One made on a phone only drafts in its chat: letting it use files or act by itself is chosen at the computer.
  z.strictObject({
    ...sealed, op: z.literal("createAutomation"), conversationId: idSchema,
    ...createRoutineSchema.pick({ name: true, prompt: true, cron: true, timeZone: true }).shape,
  }),
  z.strictObject({ ...sealed, op: z.literal("changeAutomation"), automationId: idSchema, ...updateRoutineSchema.shape }),
  z.strictObject({ ...sealed, op: z.literal("runAutomation"), automationId: idSchema }),
  z.strictObject({ ...sealed, op: z.literal("deleteAutomation"), automationId: idSchema }),
  z.strictObject({ ...sealed, op: z.literal("switchAppAutomation"), automationId: idSchema, enabled: z.boolean() }),
]);

export const conversationStateSchema = z.object({ messages: messagesSchema, runs: runsSchema, approvals: approvalsSchema });

const phoneCounterpartSchema = z.object({
  id: idSchema, name: z.string(), role: z.string(), templateId: z.string(),
  color: counterpartProfileSchema.shape.color.catch(undefined),
  avatar: counterpartProfileSchema.shape.avatar.catch(undefined),
  areaId: idSchema.nullish(),
  paused: z.boolean().optional(),
});

/** One bot in full. What it may use is said in general: never the folder, the account or the server behind it. */
export const phoneBotSchema = phoneCounterpartSchema.extend({
  revision: z.int(), status: z.enum(["active", "archived"]), style: z.string(), responsibilities: z.array(z.string()), playbook: z.string().optional(),
  /** Null for the default Dual, which uses everything by the owner's rules. */
  uses: z.object({
    files: z.enum(["none", "read", "write"]), web: z.boolean(), browser: z.boolean(),
    apps: z.array(z.object({ app: appGrantSchema.shape.app, access: appGrantSchema.shape.access })), servers: z.array(z.string()),
  }).nullable(),
  usage: usageSchema,
});
export type PhoneBot = z.infer<typeof phoneBotSchema>;

/**
 * Who the owner can talk to from a phone, and what each is doing. Only what the phone shows: a counterpart's folder,
 * model and grants stay on the computer. A colour newer than the app reads as none rather than losing the list.
 */
export const companionCounterpartsSchema = z.object({
  counterparts: z.array(phoneCounterpartSchema),
  activity: activitySchema,
  /** The owner's Dual and its areas: null until it is set up, absent on a computer from before there was one. */
  dual: z.object({ title: dualSchema.shape.title, areas: z.array(z.object(areaSchema.shape)) }).nullish(),
  /** Nobody has used this computer yet, so the phone offers setup first. */
  fresh: z.boolean().optional(),
});
export type CompanionCounterparts = z.infer<typeof companionCounterpartsSchema>;
/** What setup offers: lines of work, and what each job does. */
export const setupChoicesSchema = z.object({
  professions: professionsSchema,
  jobs: z.array(z.object({ id: z.string(), role: z.string(), description: z.string(), firstTask: z.string() })),
});
export type SetupChoices = z.infer<typeof setupChoicesSchema>;
export type PhoneCounterpart = CompanionCounterparts["counterparts"][number];

/** Every automation, and the ones an app event starts. The connected account behind one stays on the computer. */
export const phoneAutomationsSchema = z.object({
  items: z.array(routineOverviewSchema.element.omit({ upcoming: true }).extend({
    conversation: conversationSchema.pick({ id: true, title: true, counterpartId: true }),
  })),
  apps: z.array(z.object(appRoutineSchema.omit({ account: true }).shape)),
});
export type PhoneAutomations = z.infer<typeof phoneAutomationsSchema>;

/** A model and the service that runs it, named but without its address. */
const phoneModelSchema = z.object({ service: z.object({ id: z.string(), name: z.string() }), modelId: z.string() });
export type PhoneModel = z.infer<typeof phoneModelSchema>;

/** A chat as the phone lists it. Its model stays on the computer: it can name the address of a private server. */
const phoneConversationSchema = conversationSchema.omit({ model: true });

/** What each operation returns on success. */
export const companionResults = {
  pair: z.object({ name: z.string() }),
  counterparts: companionCounterpartsSchema,
  conversations: z.array(phoneConversationSchema),
  createConversation: phoneConversationSchema,
  setupChoices: setupChoicesSchema,
  setUpDual: z.object({}),
  conversation: conversationStateSchema,
  send: runSchema,
  stop: runSchema,
  decide: approvalSchema,
  bot: phoneBotSchema,
  archivedBots: z.array(phoneCounterpartSchema),
  changeBot: z.object({}),
  createBot: z.object({}),
  memory: z.array(savedFactsSchema.element.pick({ id: true, owner: true, text: true, recipients: true, source: true, pinned: true })),
  changeMemory: z.object({}),
  actions: auditSchema,
  /** `shared`: every bot reads them, not only the Dual. Saving them shares them. */
  ownerNotes: ownerProfileSchema.extend({ shared: z.boolean() }),
  saveOwnerNotes: z.object({}),
  /** `own` is the model chosen for this chat, and `usual` what it uses without one. */
  chatModel: z.object({ own: phoneModelSchema.nullable(), usual: phoneModelSchema }),
  modelServices: z.array(z.object({ id: z.string(), name: z.string() })),
  serviceModels: z.array(modelOptionSchema),
  setChatModel: z.object({}),
  usage: serviceUsageSchema,
  team: teamPartsSchema,
  inbox: inboxSchema,
  answerAlert: z.object({}),
  proactive: proactiveOverviewSchema,
  setProactive: z.object({}),
  declineProactive: z.object({}),
  appConnection: appConnectionSchema,
  connectApp: signInPageSchema,
  automations: phoneAutomationsSchema,
  createAutomation: z.object({}),
  changeAutomation: z.object({}),
  runAutomation: z.object({}),
  deleteAutomation: z.object({}),
  switchAppAutomation: z.object({}),
} as const;

export const companionResponseSchema = z.discriminatedUnion("ok", [
  z.object({ ...sealed, re: sealed.id, ok: z.literal(true), value: z.unknown() }),
  z.object({ ...sealed, re: sealed.id, ok: z.literal(false), status: z.int(), error: z.string() }),
]);

/** The first, and only, message a phone sends on a stream socket. */
export const streamOpenSchema = z.strictObject({ ...sealed, conversationId: idSchema, after: cursorSchema });

/** Every frame names the open request it answers and counts up from 0, so a dropped, reordered or replayed frame shows. */
export const streamFrameSchema = z.object({ ...sealed, re: sealed.id, s: z.int().nonnegative(), event: streamEventSchema });

export type CompanionRequest = z.infer<typeof companionRequestSchema>;
/** What a phone sends: a field the schema defaults, such as `attachments`, may be left out. */
export type CompanionRequestInput = z.input<typeof companionRequestSchema>;
export type CompanionOp = CompanionRequest["op"];
export type CompanionResponse = z.infer<typeof companionResponseSchema>;
export type ConversationState = z.infer<typeof conversationStateSchema>;
export type StreamOpen = z.infer<typeof streamOpenSchema>;
export type StreamFrame = z.infer<typeof streamFrameSchema>;
