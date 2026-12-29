// What an owner may attach to a message: a text file the model can read, or a small raster image it can see.
// The limits are the host's, not a client's: every presence and the companion use these same schemas.
import { z } from "zod";

export const MAX_ATTACHMENTS = 4;
export const MAX_TEXT_ATTACHMENT_CHARS = 60_000;
/** Base64 payload characters per image. */
export const MAX_IMAGE_DATA_CHARS = 400_000;
/** The sum of text characters and image payload characters in one message. */
export const MAX_ATTACHMENTS_TOTAL_CHARS = 900_000;

/** How the text of a ZIP starts when all of it was unpacked in the project folder. */
export const UNPACKED = "[Unpacked in the project folder: ";

export const attachmentImageMediaTypes = ["image/jpeg", "image/png", "image/webp"] as const;
export type AttachmentImageMediaType = (typeof attachmentImageMediaTypes)[number];

const base64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const base64Value = (code: number) => code >= 65 && code <= 90 ? code - 65 : code >= 97 && code <= 122 ? code - 71
  : code >= 48 && code <= 57 ? code + 4 : code === 43 ? 62 : code === 47 ? 63 : 0;
const startsWith = (bytes: readonly number[], offset: number, expected: readonly number[]) => expected.every((value, index) => bytes[offset + index] === value);

/** Decodes only the first bytes needed for the file signature, so validating a large image stays cheap. */
function prefix(base64: string, count: number): number[] {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const total = (base64.length / 4) * 3 - padding;
  const wanted = Math.min(total, count);
  const bytes: number[] = [];
  for (let index = 0; index < base64.length && bytes.length < wanted; index += 4) {
    const a = base64Value(base64.charCodeAt(index));
    const b = base64Value(base64.charCodeAt(index + 1));
    const c = base64Value(base64.charCodeAt(index + 2));
    const d = base64Value(base64.charCodeAt(index + 3));
    bytes.push((a << 2) | (b >> 4));
    if (bytes.length < wanted) bytes.push(((b & 15) << 4) | (c >> 2));
    if (bytes.length < wanted) bytes.push(((c & 3) << 6) | d);
  }
  return bytes;
}

/**
 * True when `data` is base64 whose first bytes are the file signature of `mediaType`. An SVG, a mislabelled file or
 * anything that is not base64 at all is refused: it would be active content, or simply broken.
 */
export function isAttachmentImageBase64(mediaType: AttachmentImageMediaType, data: string): boolean {
  if (typeof data !== "string" || !data || data.length > MAX_IMAGE_DATA_CHARS || !base64Pattern.test(data)) return false;
  const bytes = prefix(data, 12);
  if (bytes.length === 0) return false;
  if (mediaType === "image/jpeg") return startsWith(bytes, 0, [0xff, 0xd8, 0xff]);
  if (mediaType === "image/png") return startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return startsWith(bytes, 0, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, 8, [0x57, 0x45, 0x42, 0x50]);
}

const name = z.string().trim().min(1).max(200);

export const attachmentSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("text"), name, mediaType: z.string().trim().min(1).max(100),
    text: z.string().min(1).max(MAX_TEXT_ATTACHMENT_CHARS),
  }),
  z.strictObject({
    kind: z.literal("image"), name, mediaType: z.enum(attachmentImageMediaTypes),
    data: z.string().max(MAX_IMAGE_DATA_CHARS),
  }).superRefine((attachment, ctx) => {
    if (!isAttachmentImageBase64(attachment.mediaType, attachment.data)) {
      ctx.addIssue({ code: "custom", message: "Use a JPEG, PNG or WebP image.", path: ["data"] });
    }
  }),
]);
export type Attachment = z.infer<typeof attachmentSchema>;

/** How much of the message budget one attachment uses. */
export const attachmentChars = (attachment: Attachment): number => attachment.kind === "text" ? attachment.text.length : attachment.data.length;

/** The fields a chat message carries, so a presence event or a companion operation can add its own to them. */
export const chatMessageFields = {
  /** May be empty, but only when something is attached. */
  text: z.string().trim().max(16_000),
  attachments: z.array(attachmentSchema).max(MAX_ATTACHMENTS).default([]),
};

/** A message must say something: typed text, or at least one attachment. */
export const hasMessageContent = (message: { text: string; attachments: readonly Attachment[] }): boolean =>
  message.text.length > 0 || message.attachments.length > 0;

/** A message's attachments must fit the whole-message budget. */
export const withinAttachmentBudget = (message: { attachments: readonly Attachment[] }): boolean =>
  message.attachments.reduce((total, attachment) => total + attachmentChars(attachment), 0) <= MAX_ATTACHMENTS_TOTAL_CHARS;

export const chatMessageSchema = z.strictObject(chatMessageFields).superRefine(chatMessageRules);
export type ChatMessage = z.infer<typeof chatMessageSchema>;

interface ChatMessageShape { text: string; attachments: readonly Attachment[] }

/** Both rules a chat message must pass, applied to whatever a caller wrapped in the message's fields. */
function chatMessageRules(message: ChatMessageShape, ctx: z.RefinementCtx): void {
  if (!hasMessageContent(message)) ctx.addIssue({ code: "custom", message: "Write a message or attach a file.", path: ["text"] });
  if (!withinAttachmentBudget(message)) ctx.addIssue({ code: "custom", message: "Attachments are too large.", path: ["attachments"] });
}

/**
 * A strict object with the chat message's fields and rules, plus whatever a caller adds (an event type, an id).
 * The rules are `superRefine` rather than `refine`, so the result stays an object schema a discriminated union accepts.
 */
export function withChatMessage<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.strictObject({ ...shape, ...chatMessageFields }).superRefine((message, ctx) => chatMessageRules(message as ChatMessageShape, ctx));
}
