// Turns a file the owner picked in the chat into an attachment the host accepts. The file is read here, in the
// renderer, from the browser's own File object: no path ever reaches the main process.
import {
  attachmentChars, attachmentImageMediaTypes, isAttachmentImageBase64, MAX_ATTACHMENTS, MAX_ATTACHMENTS_TOTAL_CHARS,
  MAX_IMAGE_DATA_CHARS, MAX_TEXT_ATTACHMENT_CHARS, UNPACKED, type Attachment,
} from "@opendual/protocol";
import { browserRenderer, type AvatarBitmap, type AvatarRenderer } from "./avatar-upload.ts";

/** The longest edge of a picture sent from the computer, in pixels. */
export const IMAGE_LONG_EDGE = 1568;
/** A picture file larger than this is refused before it is decoded. */
export const MAX_IMAGE_FILE_BYTES = 12 * 1024 * 1024;
const JPEG_QUALITY = 0.85;

const TEXT_EXTENSIONS = [
  ".txt", ".md", ".markdown", ".csv", ".json", ".log", ".ts", ".tsx", ".js", ".jsx", ".py", ".html", ".css", ".yml", ".yaml", ".xml", ".sql", ".sh",
] as const;
const DOCUMENT_EXTENSIONS = [".pdf", ".docx", ".xlsx", ".pptx", ".zip"];
export const MAX_DOCUMENT_FILE_BYTES = 32 * 1024 * 1024;
/** What the file picker offers: documents, the known text extensions, and any other file the system calls text. */
export const TEXT_ACCEPT = [...DOCUMENT_EXTENSIONS, ...TEXT_EXTENSIONS, "text/*"].join(",");
export const IMAGE_ACCEPT = attachmentImageMediaTypes.join(",");

const nameOf = (file: File) => file.name.replace(/\p{C}/gu, "").trim().slice(0, 200) || "That file";
const extensionOf = (name: string) => { const dot = name.lastIndexOf("."); return dot > 0 ? name.slice(dot).toLowerCase() : ""; };
const isTextFile = (file: File) => file.type.startsWith("text/") || (TEXT_EXTENSIONS as readonly string[]).includes(extensionOf(file.name));

/** How much of the message budget the attachments already in the composer use. */
export const attachmentsChars = (attachments: readonly Attachment[]): number =>
  attachments.reduce((total, attachment) => total + attachmentChars(attachment), 0);

/** A size to show beside a file name. */
export function formatChars(chars: number): string {
  if (chars < 1024) return `${chars} B`;
  if (chars < 1024 * 1024) return `${Math.round(chars / 1024)} KB`;
  return `${(chars / (1024 * 1024)).toFixed(1)} MB`;
}

/** Reads a PDF or Office file as text. `cut` says that only its start fits a message. */
async function readDocumentAttachment(file: File, name: string, read: (name: string, bytes: ArrayBuffer) => Promise<string>): Promise<{ attachment: Attachment; cut: boolean }> {
  if (file.size > MAX_DOCUMENT_FILE_BYTES) throw new Error(`${name} is too large. Attach a document under ${formatChars(MAX_DOCUMENT_FILE_BYTES)}.`);
  const text = (await read(name, await file.arrayBuffer())).trim();
  if (!text) throw new Error(`${name} has no text in it.`);
  const cut = text.length > MAX_TEXT_ATTACHMENT_CHARS;
  const unpacked = text.startsWith(UNPACKED);
  const note = unpacked ? "\n[cut: read the rest in the folder named above.]" : extensionOf(file.name) === ".zip"
    ? "\n[cut: only part of the ZIP text fits a message. The owner can unpack the ZIP in the project folder to share the rest.]"
    : "\n[cut: the document goes on, but only this much fits a message. The owner can put the file in the project folder, where all of it can be read.]";
  return { attachment: { kind: "text", name, mediaType: "text/plain", text: cut ? text.slice(0, MAX_TEXT_ATTACHMENT_CHARS - note.length) + note : text }, cut: cut && !unpacked };
}

/** Reads a file the owner picked, whether it is a document or text. */
export async function readFileAttachment(file: File, read: (name: string, bytes: ArrayBuffer) => Promise<string>): Promise<{ attachment: Attachment; cut: boolean }> {
  if (DOCUMENT_EXTENSIONS.includes(extensionOf(file.name))) return readDocumentAttachment(file, nameOf(file), read);
  return { attachment: await readTextAttachment(file), cut: false };
}

/**
 * Reads a text file as it will be sent. A file that is not text, or is not valid UTF-8, is refused with a plain
 * reason rather than sent as mojibake.
 */
export async function readTextAttachment(file: File): Promise<Attachment> {
  const name = nameOf(file);
  if (!isTextFile(file)) throw new Error(`${name} cannot be attached. Attach a ZIP, PDF, Word, Excel, PowerPoint or text file.`);
  if (file.size === 0) throw new Error(`${name} is empty.`);
  // One character is at most four UTF-8 bytes, so a bigger file cannot fit the limit whatever it holds.
  if (file.size > MAX_TEXT_ATTACHMENT_CHARS * 4) throw new Error(`${name} is too large. Attach a text file under ${formatChars(MAX_TEXT_ATTACHMENT_CHARS)}.`);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error(`${name} is not a text file. It looks like binary data.`);
  }
  if (text.includes("\u0000")) throw new Error(`${name} is not a text file. It looks like binary data.`);
  const trimmed = text.replace(/^\uFEFF/, "");
  if (!trimmed.trim()) throw new Error(`${name} has no text in it.`);
  if (trimmed.length > MAX_TEXT_ATTACHMENT_CHARS) throw new Error(`${name} is too large. Attach a text file under ${formatChars(MAX_TEXT_ATTACHMENT_CHARS)}.`);
  return { kind: "text", name, mediaType: file.type || "text/plain", text: trimmed };
}

/**
 * Shrinks a picture to something a model can look at and the host will accept: at most IMAGE_LONG_EDGE pixels on
 * its longest side, JPEG, with the data URL prefix removed. The file itself is never changed.
 */
export async function readImageAttachment(file: File, override: Partial<AvatarRenderer> = {}): Promise<Attachment> {
  const name = nameOf(file);
  if (!(attachmentImageMediaTypes as readonly string[]).includes(file.type)) throw new Error(`${name} needs to be a JPG, PNG or WebP image.`);
  if (file.size === 0) throw new Error(`${name} is empty.`);
  if (file.size > MAX_IMAGE_FILE_BYTES) throw new Error(`${name} is too large. Choose an image under ${formatChars(MAX_IMAGE_FILE_BYTES)}.`);
  const renderer = { ...browserRenderer, ...override };
  let bitmap: AvatarBitmap;
  try {
    bitmap = await renderer.decode(file);
  } catch {
    throw new Error(`${name} can't be opened as an image.`);
  }
  if (!bitmap.width || !bitmap.height) {
    bitmap.close?.();
    throw new Error(`${name} can't be opened as an image.`);
  }
  try {
    const scale = Math.min(1, IMAGE_LONG_EDGE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = renderer.createCanvas();
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This computer could not prepare the image.");
    // JPEG has no transparency; without this, clear areas turn black.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height, 0, 0, width, height);
    const url = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
    const data = url.slice(url.indexOf(",") + 1);
    if (data.length > MAX_IMAGE_DATA_CHARS || !isAttachmentImageBase64("image/jpeg", data)) {
      throw new Error(`${name} could not be prepared as a picture. Try a smaller or simpler image.`);
    }
    return { kind: "image", name, mediaType: "image/jpeg", data };
  } finally {
    bitmap.close?.();
  }
}

/** Why a new attachment cannot join the ones already in the composer, or undefined when it can. */
export function attachmentRefusal(current: readonly Attachment[], attachment: Attachment): string | undefined {
  if (current.length >= MAX_ATTACHMENTS) return `You can attach up to ${MAX_ATTACHMENTS} files to one message.`;
  if (attachmentsChars([...current, attachment]) > MAX_ATTACHMENTS_TOTAL_CHARS) return "These files are too large to send together. Remove one, or attach a smaller file.";
  return undefined;
}
