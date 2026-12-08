// The presence API: the one contract every presence (desktop, phone, terminal, voice, a meeting) uses to reach the
// host. Events come in through POST /v1/presence/events; actions go out on the event stream, filtered by what
// the presence declared it can receive.
import { z } from "zod";
import { approvalDecisionSchema, approvalSchema, idSchema, runSchema, sendMessageSchema, type StreamEvent } from "./index.ts";

export const presenceKinds = ["desktop", "phone", "terminal", "voice", "meeting"] as const;
/**
 * What a presence can do with outbound actions.
 * - text: receives reply text as it streams.
 * - speak: receives `say` actions to speak aloud.
 * - show: receives `show` actions to display.
 * - owner: an interface the owner uses. Only it sees approval requests and run internals (tool inputs), and only it
 *   may answer approvals or stop runs. A meeting presence must never declare it.
 */
export const capabilities = ["text", "speak", "show", "owner"] as const;
export type Capability = (typeof capabilities)[number];

export const presenceSchema = z.strictObject({
  kind: z.enum(presenceKinds),
  name: z.string().trim().min(1).max(60),
  can: z.array(z.enum(capabilities)).max(capabilities.length),
}).refine((presence) => !(presence.kind === "meeting" && presence.can.includes("owner")), {
  message: "A meeting presence cannot declare the owner capability.", path: ["can"],
});
export type Presence = z.infer<typeof presenceSchema>;

const text = sendMessageSchema.shape.text;
const meetingId = z.string().trim().min(1).max(200);
export const presenceEventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("owner.message"), conversationId: idSchema, text }),
  /** A final transcript of something the owner said. Interim segments stay in the presence. */
  z.strictObject({ type: z.literal("owner.speech"), conversationId: idSchema, text }),
  z.strictObject({ type: z.literal("approval.answer"), approvalId: idSchema, decision: approvalDecisionSchema.shape.decision }),
  z.strictObject({ type: z.literal("run.stop"), runId: idSchema }),
  z.strictObject({ type: z.literal("meeting.started"), conversationId: idSchema, meetingId,
    title: z.string().trim().min(1).max(200).optional(), participants: z.array(z.string().trim().min(1).max(200)).max(200) }),
  z.strictObject({ type: z.literal("meeting.ended"), conversationId: idSchema, meetingId }),
  z.strictObject({ type: z.literal("meeting.question"), conversationId: idSchema, meetingId, from: z.string().trim().min(1).max(200), text }),
]);
export type PresenceEvent = z.infer<typeof presenceEventSchema>;

export const presenceRequestSchema = z.strictObject({ presence: presenceSchema, event: presenceEventSchema });
export type PresenceRequest = z.infer<typeof presenceRequestSchema>;

/** What the host answers for each event it handles. Meeting events answer 501 until the Claude Meet integration exists. */
export const presenceResults = {
  "owner.message": runSchema,
  "owner.speech": runSchema,
  "approval.answer": approvalSchema,
  "run.stop": runSchema,
} as const;
export type HandledEvent = keyof typeof presenceResults;

/** Events only an owner presence may send. */
export const ownerEvents: ReadonlySet<PresenceEvent["type"]> = new Set(["owner.message", "owner.speech", "approval.answer", "run.stop"]);

/** The capability an outbound action needs. Run status goes to every presence. */
export function canReceive(can: ReadonlySet<Capability>, event: StreamEvent): boolean {
  switch (event.data.type) {
    case "run.updated": return true;
    case "text.delta": return can.has("text");
    case "say": return can.has("speak");
    case "show": return can.has("show");
    case "approval.updated":
    case "harness.event": return can.has("owner");
  }
}
