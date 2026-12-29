// Attachments inside a stored message. The orchestrator turns what the owner attached into ordinary content blocks,
// and everything that must not see an attachment (summaries, learning, search, eval cases) reads them back out here,
// so one definition decides what an attachment block looks like.
import type { Attachment } from "@opendual/protocol";
import type { MessageParam } from "./types.ts";

/** A text block that carries a file's contents. Everything else treats a block with this prefix as an attachment. */
const FILE_PATTERN = /^Attached file (.+) \(([^()]*)\):\n\n([\s\S]+)$/;
/** The label that names an image, since an image block itself has nowhere to keep its name. */
const IMAGE_PATTERN = /^Attached image (.+) \(([^()]*)\)\.$/;

type Block = { type?: string; text?: string; source?: { media_type?: string; data?: string }; content?: unknown };

const blocks = (content: MessageParam["content"] | undefined): Block[] => (Array.isArray(content) ? content as Block[] : []);

interface Label { kind: "text" | "image"; name: string; mediaType: string; body?: string }

/** What an attachment block holds, or undefined for a block the owner or the model wrote. */
function labelOf(block: Block | undefined): Label | undefined {
  if (block?.type !== "text" || typeof block.text !== "string") return undefined;
  const file = FILE_PATTERN.exec(block.text);
  if (file) return { kind: "text", name: file[1]!, mediaType: file[2]!, body: file[3]! };
  const image = IMAGE_PATTERN.exec(block.text);
  return image ? { kind: "image", name: image[1]!, mediaType: image[2]! } : undefined;
}

/** True for a block that carries an attachment's name or contents rather than something anybody typed. */
export function isAttachmentBlock(block: unknown): boolean {
  return labelOf(block as Block) !== undefined;
}

/** What a text attachment becomes in a stored message. */
export const attachmentFileText = (name: string, mediaType: string, text: string): string =>
  `Attached file ${name} (${mediaType}):\n\n${text}`;

/** The label that precedes an image block, so the image's name survives in the message. */
export const attachmentImageLabel = (name: string, mediaType: string): string => `Attached image ${name} (${mediaType}).`;

/**
 * The content of an owner's message with attachments: the typed text first (left out when empty), then each
 * attachment in the order it was sent. Text files become text blocks; images become a label and an image block.
 */
export function messageContent(text: string, attachments: readonly Attachment[] = []): NonNullable<MessageParam["content"]> {
  if (attachments.length === 0) return text;
  const content: Array<Record<string, unknown>> = text ? [{ type: "text", text }] : [];
  for (const attachment of attachments) {
    if (attachment.kind === "text") {
      content.push({ type: "text", text: attachmentFileText(attachment.name, attachment.mediaType, attachment.text) });
    } else {
      content.push({ type: "text", text: attachmentImageLabel(attachment.name, attachment.mediaType) });
      content.push({ type: "image", source: { type: "base64", media_type: attachment.mediaType, data: attachment.data } });
    }
  }
  return content as unknown as NonNullable<MessageParam["content"]>;
}

/** The images a stored message carries, each with the name from the label that precedes it when there is one. */
export function imageBlocks(content: MessageParam["content"] | undefined): Array<{ name?: string; mediaType: string; data: string }> {
  const found: Array<{ name?: string; mediaType: string; data: string }> = [];
  let name: string | undefined;
  for (const block of blocks(content)) {
    const label = labelOf(block);
    if (label) {
      name = label.kind === "image" ? label.name : undefined;
      continue;
    }
    if (block.type !== "image" || !block.source?.data) continue;
    found.push({ ...(name && { name }), mediaType: block.source.media_type ?? "", data: block.source.data });
    name = undefined;
  }
  return found;
}

/** The pictures that tools returned in a message, in the order of their calls. */
export const toolImages = (content: MessageParam["content"] | undefined): Array<{ mediaType: string; data: string }> =>
  blocks(content).flatMap((block) => block.type === "tool_result" && Array.isArray(block.content) ? imageBlocks(block.content as MessageParam["content"]) : []);

/** A message with every picture in its tool results replaced by a note. */
function withoutToolImages(message: MessageParam, note: string): MessageParam {
  if (!toolImages(message.content).length) return message;
  return { ...message, content: (message.content as Block[]).map((block) => block.type === "tool_result" && Array.isArray(block.content)
    ? { ...block, content: (block.content as Block[]).map((part) => part.type === "image" ? { type: "text", text: note } : part) } : block) } as MessageParam;
}

/** At most twice this many pictures from tools go with a request. Every request carries them again. */
const RECENT_TOOL_IMAGES = 8;

/**
 * Leaves out the older pictures from tools, which the model can look at again. They go several at a time: what a provider
 * remembers of a conversation only counts up to the first change in it.
 */
export function withRecentToolImages(messages: readonly MessageParam[]): MessageParam[] {
  const counts = messages.map(({ content }) => toolImages(content).length);
  let old = Math.floor(Math.max(0, counts.reduce((sum, count) => sum + count, 0) - RECENT_TOOL_IMAGES) / RECENT_TOOL_IMAGES) * RECENT_TOOL_IMAGES;
  return messages.map((message, index) => {
    if (!counts[index] || old < counts[index]!) { old = counts[index] ? 0 : old; return message; }
    old -= counts[index]!;
    return withoutToolImages(message, "[picture left out here: it was shown earlier. Read the file again to see it]");
  });
}

/** The attachments a stored message carries, in the order they were sent. */
export function attachmentsOf(content: MessageParam["content"] | undefined): Attachment[] {
  const found: Attachment[] = [];
  let pending: Label | undefined;
  for (const block of blocks(content)) {
    const label = labelOf(block);
    if (label) {
      if (label.kind === "text") found.push({ kind: "text", name: label.name, mediaType: label.mediaType, text: label.body! });
      else pending = label;
      continue;
    }
    if (block.type !== "image" || !block.source?.data || !pending) continue;
    found.push({
      kind: "image", name: pending.name, data: block.source.data,
      mediaType: block.source.media_type as "image/jpeg" | "image/png" | "image/webp",
    });
    pending = undefined;
  }
  return found;
}

/** Every text block that is not an attachment's, joined as the transcript shows it. */
export function plainText(content: MessageParam["content"] | undefined): string {
  if (typeof content === "string") return content;
  return blocks(content).flatMap((block) => (block.type === "text" && typeof block.text === "string" && !isAttachmentBlock(block) ? [block.text] : [])).join("");
}

/** The first text block the owner wrote, without any attachment's text. Empty when there is none. */
export function firstPlainText(content: MessageParam["content"] | undefined): string {
  if (typeof content === "string") return content;
  return blocks(content).find((block) => block.type === "text" && typeof block.text === "string" && !isAttachmentBlock(block))?.text ?? "";
}

/** A message with every attachment replaced by a short note: what a summarizer or an eval case may see. */
export function withoutAttachments(message: MessageParam): MessageParam {
  if (!Array.isArray(message.content)) return message;
  const content: unknown[] = [];
  for (const block of withoutToolImages(message, "[picture]").content as Block[]) {
    const label = labelOf(block as Block);
    if (label) content.push({ type: "text", text: `[attached ${label.kind === "image" ? "image" : "file"}: ${label.name}]` });
    else if ((block as Block).type !== "image") content.push(block);
  }
  return { ...message, content } as MessageParam;
}

const NOT_SEEN = "this model did not take the picture, so you have not seen it. Say so if it matters";

/** A message with every image replaced by a note that says the model did not get to see it. No image data is left. */
export function withoutImages(message: MessageParam): MessageParam {
  if (!Array.isArray(message.content)) return message;
  const names = imageBlocks(message.content);
  let seen = 0;
  const content: unknown[] = (withoutToolImages(message, `[${NOT_SEEN}]`).content as Block[]).map((block) => {
    if ((block as Block).type !== "image") return block;
    const image = names[seen++];
    const size = Math.round(((image?.data.length ?? 0) * 3) / 4);
    return {
      type: "text",
      text: `[attached image: ${image?.name ?? image?.mediaType ?? "image"}${image ? ` (${image.mediaType}, about ${size} bytes)` : ""}: ${NOT_SEEN}]`,
    };
  });
  return { ...message, content } as MessageParam;
}

/** What an image costs the history budget: enough to notice, far less than the base64 a single image carries. */
const IMAGE_CHARS = 6_000;

/** Roughly how much of the history budget a message takes, counting an image as a fixed size, not its data. */
export function historyChars(messages: readonly MessageParam[]): number {
  const size = (block: Block): number => block.type === "text" ? block.text?.length ?? 0 : block.type === "image" ? IMAGE_CHARS
    : block.type === "tool_result" && Array.isArray(block.content) ? (block.content as Block[]).reduce((sum, part) => sum + size(part), 0)
      : JSON.stringify(block).length;
  return messages.reduce((total, { content }) => total + (typeof content === "string" ? content.length : blocks(content).reduce((sum, block) => sum + size(block), 0)), 0);
}
