// What a paired phone may ask the companion, and what it gets back. These are the decrypted payloads; on the wire
// every one travels sealed (see @opendual/secure-channel). The request union is the companion's whole allowlist:
// settings, keys and tool configuration have no operation at all.
import { z } from "zod";
import {
  approvalDecisionSchema, approvalsSchema, conversationSchema, conversationsSchema, cursorSchema, idSchema,
  messagesSchema, runSchema, runsSchema, approvalSchema, streamEventSchema,
} from "./index.ts";

const sealed = {
  t: z.number(),
  id: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
};

export const companionRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ ...sealed, op: z.literal("pair"), name: z.string().trim().min(1).max(60) }),
  z.strictObject({ ...sealed, op: z.literal("conversations") }),
  z.strictObject({ ...sealed, op: z.literal("createConversation"), title: z.string().trim().min(1).max(200).optional() }),
  z.strictObject({ ...sealed, op: z.literal("conversation"), conversationId: idSchema }),
  z.strictObject({ ...sealed, op: z.literal("send"), conversationId: idSchema, text: z.string().trim().min(1).max(16_000) }),
  z.strictObject({ ...sealed, op: z.literal("stop"), runId: idSchema }),
  z.strictObject({ ...sealed, op: z.literal("decide"), approvalId: idSchema, decision: approvalDecisionSchema.shape.decision }),
]);

export const conversationStateSchema = z.object({ messages: messagesSchema, runs: runsSchema, approvals: approvalsSchema });

/** What each operation returns on success. */
export const companionResults = {
  pair: z.object({ name: z.string() }),
  conversations: conversationsSchema,
  createConversation: conversationSchema,
  conversation: conversationStateSchema,
  send: runSchema,
  stop: runSchema,
  decide: approvalSchema,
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
export type CompanionOp = CompanionRequest["op"];
export type CompanionResponse = z.infer<typeof companionResponseSchema>;
export type ConversationState = z.infer<typeof conversationStateSchema>;
export type StreamOpen = z.infer<typeof streamOpenSchema>;
export type StreamFrame = z.infer<typeof streamFrameSchema>;
