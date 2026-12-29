// The text of the documents people work with: PDF, Word, Excel and PowerPoint.
import { join } from "node:path";
import { Worker } from "node:worker_threads";

export const DOCUMENT_KINDS = [".pdf", ".docx", ".xlsx", ".pptx"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

/** The kinds by how a website names them. */
export const DOCUMENT_TYPES: Readonly<Record<string, DocumentKind>> = {
  "application/pdf": ".pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
};

export const documentKind = (name: string): DocumentKind | undefined => DOCUMENT_KINDS.find((kind) => name.toLowerCase().endsWith(kind));
export const attachmentDocumentKind = (name: string): DocumentKind | ".zip" | undefined =>
  name.toLowerCase().endsWith(".zip") ? ".zip" : documentKind(name);

/** Beside this file when run from source, and built next to the host in the desktop app, where there is no such address. */
const workerFile = import.meta.url ? new URL("./worker.ts", import.meta.url) : join(__dirname, "document-worker.cjs");

export function documentText(bytes: Uint8Array, kind: DocumentKind | ".zip", signal?: AbortSignal): Promise<string> {
  if (bytes.length > MAX_DOCUMENT_BYTES) return Promise.reject(new Error(`The file is over ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB, which is too large to read.`));
  // What Office saves with a password, and its formats from before 2007, start the same way.
  if (kind !== ".pdf" && kind !== ".zip" && bytes[0] === 0xd0 && bytes[1] === 0xcf) return Promise.reject(new Error("The file is locked with a password, or was saved in an old format. Save it again without a password."));
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(workerFile, { workerData: { bytes: new Uint8Array(bytes), kind }, resourceLimits: { maxOldGenerationSizeMb: 512 }, env: {}, execArgv: ["--disable-warning=ExperimentalWarning"] });
    const end = (finish: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stopped);
      finish();
      void worker.terminate();
    };
    const stopped = () => end(() => reject(new Error("Stopped.")));
    const timer = setTimeout(() => end(() => reject(new Error("The file took too long to read."))), TIMEOUT_MS);
    signal?.addEventListener("abort", stopped, { once: true });
    worker.once("message", ({ text, problem }: { text?: string; problem?: string }) => end(() => text === undefined ? reject(new Error(problem)) : resolve(text)));
    worker.once("error", () => end(() => reject(new Error("The file could not be read. It may be damaged or too large."))));
    worker.once("exit", () => end(() => reject(new Error("The file could not be read."))));
  });
}
