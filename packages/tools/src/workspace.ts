// Workspace file tools: read, list and write files under one root folder, and nowhere else.
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readdir, readlink, realpath, type FileHandle } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep, win32 } from "node:path";
import { defineTool, type Picture, type Tool } from "@opendual/core/tools";
import { attachmentImageMediaTypes, guardedName, isAttachmentImageBase64, MAX_IMAGE_DATA_CHARS } from "@opendual/protocol";
import { z } from "zod";
import { documentKind, documentText, MAX_DOCUMENT_BYTES, type DocumentKind } from "./documents/read.ts";
import { madeHere, writeDocument, type PrintPdf } from "./documents/write.ts";

const MAX_READ_BYTES = 8 * 1024 * 1024;
/** One part of a file, under the harness's own limit for a tool result, so the note about the rest is never cut off. */
const MAX_SHOWN_CHARS = 18_000;
/** A search stops at these, and says so. */
const SEARCH = { files: 5_000, fileBytes: 1024 * 1024, matches: 60, lineChars: 200, ms: 20_000 };
/** Folders of installed or generated files, which would bury the owner's own. */
const SKIPPED_FOLDERS = new Set(["node_modules", "__pycache__", "venv", "dist", "build", "target", "coverage"]);
const MAX_WRITE_CHARS = 1024 * 1024;
/** The text one edit looks for. It only has to be long enough to be in the file once. */
const MAX_FIND = { chars: 10_000, lines: 1_000 };
const MAX_LIST_ENTRIES = 1000;

const pathInput = z.string().min(1).max(1024).describe("Path relative to the workspace folder, using / between folders");

/** Splits a model-supplied path into plain names, refusing anything that could point outside the root. */
export function workspaceParts(path: string): string[] {
  if (path.includes("\0")) throw new Error("The path contains a NUL character.");
  if (isAbsolute(path) || win32.isAbsolute(path) || /^[A-Za-z]:/.test(path)) throw new Error("Use a path relative to the workspace, not an absolute one.");
  const parts = path.split(/[\\/]+/).filter((part) => part !== "" && part !== ".");
  // Windows drops trailing dots and spaces from names, so ".. " or "..." could act as "..". A ":" opens a drive or a stream.
  for (const part of parts) {
    if (/^[. ]+$/.test(part)) throw new Error("The path may not go up a folder (\"..\").");
    if (part.includes(":")) throw new Error("The path may not contain \":\".");
  }
  return parts;
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * The checked absolute path for `path`. Every part that exists must be a real folder or file, never a link, and the
 * real location must stay under the root.
 */
// These checks happen before a file is opened. `pinned` closes the gap between the two.
export async function locate(root: string, path: string): Promise<string> {
  const parts = workspaceParts(path);
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new Error("Links are not followed in the workspace.");
    } catch (error) {
      if (missing(error)) return join(root, ...parts);
      throw error;
    }
  }
  // Windows can know the root by a short name too (RUNNER~1), so both are resolved. A root swapped for a link stops at `pinned`.
  if (!inside(await realpath(root), await realpath(current))) throw new Error("The path leaves the workspace.");
  return current;
}

/**
 * Does `work` in a folder that `locate` checked, through a path that still leads there when something swaps a link in
 * meanwhile. On a server, bots' commands change the same folder from a container that must not reach the host's data.
 * ponytail: Linux only. Elsewhere commands run as the owner, who can open those files anyway.
 */
export async function pinned<T>(folder: string, work: (at: string) => Promise<T>): Promise<T> {
  if (process.platform !== "linux") return work(folder);
  const handle = await open(folder, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const at = `/proc/self/fd/${handle.fd}`;
    if (await readlink(at) !== folder) throw new Error("The path leaves the workspace.");
    return await work(at);
  } finally {
    await handle.close();
  }
}

/** Opens a file that `locate` checked, and checks what was opened. */
export async function openFile(file: string, flags: number, mode?: number): Promise<FileHandle> {
  return pinned(dirname(file), async (at) => {
    // O_NONBLOCK, so a pipe under that name cannot hold the host up.
    const handle = await open(join(at, basename(file)), flags | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0), mode);
    try {
      ordinary(await handle.stat());
      return handle;
    } catch (error) {
      await handle.close();
      throw error;
    }
  });
}

/** Makes the folders on the way to a file, each inside the one before it. */
export async function makeFolders(root: string, parts: readonly string[]): Promise<void> {
  let folder = root;
  for (const part of parts) {
    await pinned(folder, (at) => mkdir(join(at, part))).catch((error: unknown) => {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    });
    folder = join(folder, part);
  }
}

export async function regularFile(path: string) {
  return ordinary(await lstat(path));
}

function ordinary(info: Stats): Stats {
  if (!info.isFile()) throw new Error("Not a regular file.");
  if (info.nlink > 1) throw new Error("Files with more than one hard link are not used.");
  return info;
}

/** The first `maxBytes` of a file. */
async function readBytes(file: string, maxBytes: number): Promise<{ bytes: Buffer; size: number; cut: boolean }> {
  await regularFile(file);
  const handle = await openFile(file, constants.O_RDONLY);
  try {
    const info = await handle.stat();
    const buffer = Buffer.alloc(Math.min(info.size, maxBytes));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return { bytes: buffer.subarray(0, bytesRead), size: info.size, cut: info.size > bytesRead };
  } finally {
    await handle.close();
  }
}

/** A file's text, or none when it is not text. */
async function readText(file: string, maxBytes: number): Promise<{ text?: string; size: number; cut: boolean }> {
  const { bytes, ...rest } = await readBytes(file, maxBytes);
  return { ...(!bytes.includes(0) && { text: bytes.toString("utf8") }), ...rest };
}

async function readDocument(file: string, kind: DocumentKind, signal: AbortSignal): Promise<string> {
  const { bytes, cut } = await readBytes(file, MAX_DOCUMENT_BYTES);
  if (cut) throw new Error(`The file is over ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB, which is too large to read.`);
  return documentText(bytes, kind, signal);
}

/** Every line under `target` that contains `search`. Hidden files are left out: that is where keys and tool settings live. */
async function searchFiles(root: string, target: string, search: string, signal: AbortSignal): Promise<string> {
  const wanted = search.toLowerCase();
  const found: string[] = [];
  let shown = 0;
  const until = Date.now() + SEARCH.ms;
  let files = 0;
  let large = 0;
  let stopped = "";
  let unread = 0;
  /** Reading a document takes far longer than reading text, so they come last. */
  const documents: string[] = [];
  const inFile = async (file: string) => {
    if (++files > SEARCH.files) { stopped = `after ${SEARCH.files} files`; return; }
    if (Date.now() > until) { stopped = "because it took too long"; return; }
    const kind = documentKind(file);
    const read = kind ? await readDocument(file, kind, AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, until - Date.now()))])).then((text) => ({ text, cut: false }), () => { unread++; })
      : await readText(file, SEARCH.fileBytes).catch(() => undefined); // a link, or gone since it was listed
    signal.throwIfAborted();
    if (read?.text === undefined) return;
    if (read.cut) large++;
    const name = relative(root, file).replaceAll(sep, "/");
    for (const [index, line] of read.text.split("\n").entries()) {
      const at = line.toLowerCase().indexOf(wanted);
      if (at < 0) continue;
      if (found.length === SEARCH.matches) { stopped = `after ${SEARCH.matches} matches`; return; }
      const from = Math.max(0, at - SEARCH.lineChars / 2);
      const match = `${name}:${index + 1}: ${line.slice(from, from + SEARCH.lineChars).trim()}`;
      if ((shown += match.length + 1) > MAX_SHOWN_CHARS) { stopped = `after ${found.length} matches`; return; }
      found.push(match);
    }
  };
  const walk = async (folder: string): Promise<void> => {
    const entries = await pinned(folder, (at) => readdir(at, { withFileTypes: true })).catch(() => []);
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (stopped) return;
      signal.throwIfAborted();
      if (guardedName(entry.name)) continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) { if (!SKIPPED_FOLDERS.has(entry.name)) await walk(path); } else if (entry.isFile()) { if (documentKind(entry.name)) documents.push(path); else await inFile(path); }
    }
  };
  if ((await lstat(target)).isDirectory()) await walk(target);
  else await inFile(target);
  for (const file of documents) { if (stopped) break; await inFile(file); }
  const notes = [stopped && `stopped ${stopped}: search a smaller folder or a longer text`, large && `${large} large files were searched only in their first MB`,
    unread && `${unread} documents could not be read`].filter(Boolean);
  return `${found.join("\n") || "No matches. Hidden files, installed packages and build folders are not searched."}${notes.length ? `\n[${notes.join("; ")}]` : ""}`;
}

/** A whole file to edit. One that would not be saved back exactly as it was is refused. */
async function editable(file: string): Promise<string> {
  const { text, cut } = await readText(file, MAX_WRITE_CHARS);
  if (cut) throw new Error("The file is too large to edit.");
  if (text === undefined || text.includes("\ufffd")) throw new Error("Only UTF-8 text files can be edited.");
  return text;
}

/** Applies each edit in turn. The text to replace must be there exactly once, so an edit never lands in the wrong place. */
export function applyEdits(text: string, edits: readonly { find: string; replace: string }[]): string {
  // Models write \n; a file with Windows line ends keeps them.
  const windows = text.includes("\r\n");
  return edits.reduce((current, edit, index) => {
    // A file can mix both line ends, so a line end in `find` matches either.
    const wanted = edit.find.split(/\r?\n/);
    if (edit.find.length > MAX_FIND.chars || wanted.length > MAX_FIND.lines) throw new Error("The text to replace is too long. Give only a few lines of it; nothing was changed.");
    const find = new RegExp(wanted.map((line) => line.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("\\r?\\n"), "g");
    const match = find.exec(current);
    const which = edits.length > 1 ? `Edit ${index + 1}: the` : "The";
    if (!match) throw new Error(`${which} text to replace is not in the file. Read the file again; nothing was changed.`);
    const [old] = match;
    const at = match.index;
    find.lastIndex = at + (old.startsWith("\r\n") ? 2 : 1);
    if (find.test(current)) throw new Error(`${which} text to replace is in the file more than once. Include more of the lines around it; nothing was changed.`);
    const crlf = old.includes("\n") ? old.includes("\r\n") : windows;
    return current.slice(0, at) + (crlf ? edit.replace.replace(/\r?\n/g, "\r\n") : edit.replace) + current.slice(at + old.length);
  }, text);
}

const PICTURE = /\.(?:png|jpe?g|webp)$/i;
const MAX_PICTURE_BYTES = Math.floor(MAX_IMAGE_DATA_CHARS / 4) * 3;

/** A picture for the model to look at, or none when the file is not one, whatever its name says. */
async function readPicture(file: string): Promise<Picture | undefined> {
  const { bytes, size, cut } = await readBytes(file, MAX_PICTURE_BYTES);
  if (cut) {
    throw new Error(`The picture is ${Math.ceil(size / 1024)} KB, and only one up to ${Math.floor(MAX_PICTURE_BYTES / 1024)} KB can be looked at. `
      + "Make a smaller JPEG copy and read that, such as with: ffmpeg -i big.png -vf \"scale='min(1280,iw)':-2\" -q:v 5 small.jpg");
  }
  const data = bytes.toString("base64");
  const mediaType = attachmentImageMediaTypes.find((type) => isAttachmentImageBase64(type, data));
  return mediaType && { mediaType, data };
}

/** One part of a file for a model, by lines, with a note about the rest. */
export async function readPart(file: string, fromLine: number, signal: AbortSignal): Promise<string> {
  const kind = documentKind(file);
  const { text, size, cut } = kind ? { text: await readDocument(file, kind, signal), size: 0, cut: false } : await readText(file, MAX_READ_BYTES);
  if (text === undefined) return `Binary file, ${size} bytes. Not shown.`;
  const lines = text.split("\n");
  if (fromLine > lines.length) return `The file has ${lines.length} lines.`;
  let end = fromLine - 1;
  let shown = 0;
  while (end < lines.length && (end === fromLine - 1 || shown + lines[end]!.length < MAX_SHOWN_CHARS)) shown += lines[end++]!.length + 1;
  const part = lines.slice(fromLine - 1, end).join("\n");
  const rest = [part.length > MAX_SHOWN_CHARS && `line ${fromLine} is too long to show whole`, end < lines.length && `${lines.length - end} more lines; read on with fromLine ${end + 1}`, cut && `only the first ${MAX_READ_BYTES / 1024 / 1024} MB of the file can be read`].filter(Boolean).join("; ");
  return `${part.slice(0, MAX_SHOWN_CHARS)}${rest ? `\n[cut: ${rest}]` : ""}`;
}

export function workspaceTools(root: string, { printPdf }: { printPdf?: PrintPdf } = {}): Tool[] {
  // The root itself is resolved once, so a link in the owner's chosen path is fine; links inside it are not.
  const realRoot = mkdir(root, { recursive: true }).then(() => realpath(root));
  // Each tool awaits it and reports the failure; this keeps it from counting as unhandled before the first call.
  realRoot.catch(() => {});
  // Node's file errors name the full path; the model (and its provider) should see paths relative to the workspace only.
  const relativeErrors = (tool: Tool): Tool => ({
    ...tool,
    run: async (input, context) => {
      try {
        return await tool.run(input, context);
      } catch (error) {
        const root = await realRoot.catch(() => "");
        if (!root || !(error instanceof Error) || !error.message.includes(root)) throw error;
        throw new Error(error.message.replaceAll(`${root}${sep}`, "").replaceAll(root, "."));
      }
    },
  });

  return [
    // Searching and editing are part of read_file and write_file, not tools of their own, so an owner who blocked one of
    // those, or allowed saving in one folder only, has blocked or limited all of it.
    defineTool({
      name: "read_file",
      description: "Read a file from the owner's workspace folder: text, PDF, Word (.docx), Excel (.xlsx) or PowerPoint (.pptx), or look at a picture (PNG, JPEG or WebP). A long file comes in parts: use fromLine for the next one. "
        + "With `search`, path can also be a folder (\".\" for all of it), and you get the lines that contain that text, with file names and line numbers. "
        + "Search first when you do not know which file something is in.",
      actionClass: "read",
      input: z.object({
        path: pathInput, fromLine: z.int().min(1).optional().describe("The line to start reading at"),
        search: z.string().trim().min(1).max(200).optional().describe("Plain text to find, in any letter case. Not a pattern."),
      }),
      run: async ({ path, fromLine = 1, search }, { signal, show }) => {
        const root = await realRoot;
        const target = await locate(root, path);
        if (search !== undefined) return searchFiles(root, target, search, signal);
        const picture = show && PICTURE.test(target) ? await readPicture(target) : undefined;
        if (!picture) return readPart(target, fromLine, signal);
        show!(picture);
        return `The picture ${path} (${Buffer.byteLength(picture.data, "base64")} bytes):`;
      },
    }),
    defineTool({
      name: "list_files",
      description: "List one folder of the owner's workspace. Folders end with /.",
      actionClass: "read",
      input: z.object({ path: pathInput.default(".") }),
      run: async ({ path }) => {
        const folder = await locate(await realRoot, path);
        const entries = await pinned(folder, (at) => readdir(at, { withFileTypes: true }));
        const names = entries.slice(0, MAX_LIST_ENTRIES).map((entry) =>
          entry.isDirectory() ? `${entry.name}/` : entry.isSymbolicLink() ? `${entry.name} (link, not followed)` : entry.name);
        if (entries.length > MAX_LIST_ENTRIES) names.push(`[${entries.length - MAX_LIST_ENTRIES} more entries not shown]`);
        return names.length ? names.join("\n") : "(empty folder)";
      },
    }),
    defineTool({
      name: "write_file",
      description: "Save a text file in the owner's workspace folder. Give `content` to create or replace the whole file; missing folders are created. "
        + "Give `edits` instead to change parts of an existing file: each `find` is exact text that is in the file once. Prefer edits for a small change. "
        + "A path that ends in .docx, .pdf, .pptx or .xlsx makes a real document. For .docx and .pdf, give the content as Markdown: headings, lists, tables, bold, links. "
        + "For .pptx, Markdown with one # heading per slide and short points or a table under it. "
        + "For .xlsx, comma-separated rows with the headings first; start each sheet with a line `# Sheet: Name`, and write formulas as =SUM(B2:B9). "
        + "Documents take no edits: give the whole content again.",
      actionClass: "write",
      input: z.object({
        path: pathInput, content: z.string().max(MAX_WRITE_CHARS).optional(),
        edits: z.array(z.object({ find: z.string().min(1).max(MAX_WRITE_CHARS), replace: z.string().max(MAX_WRITE_CHARS) })).min(1).max(50).optional(),
      }).refine(({ content, edits }) => (content === undefined) !== (edits === undefined), "Give either content or edits."),
      run: async ({ path, content: whole, edits }, { signal }) => {
        const root = await realRoot;
        const parts = workspaceParts(path);
        if (!parts.length) throw new Error("Name a file to write.");
        await locate(root, parts.slice(0, -1).join("/") || ".");
        const kind = documentKind(parts.at(-1)!);
        if (kind && edits) throw new Error("A document cannot be edited in place. Read it, then give its whole new content.");
        if (/\.(?:doc|xls|ppt)$/i.test(parts.at(-1)!)) throw new Error("Save it in today's format instead: .docx, .xlsx or .pptx.");
        if (whole !== undefined) await makeFolders(root, parts.slice(0, -1));
        // Check again now that the folders exist: none of them may be a link.
        const file = await locate(root, path);
        try {
          await regularFile(file);
        } catch (error) {
          if (!missing(error)) throw error;
          if (edits) throw new Error("There is no such file to edit. Give its content to create it.");
        }
        const content = kind ? await writeDocument(kind, whole!, printPdf, signal) : whole ?? applyEdits(await editable(file), edits!);
        if (content.length > MAX_WRITE_CHARS && !kind) throw new Error("The file would be too large.");
        // Our own document can be made again. Anyone else's holds more than its text, such as pictures and layout, which would be lost.
        const old = kind && await readBytes(file, MAX_DOCUMENT_BYTES).catch((error) => { if (!missing(error)) throw error; });
        if (old && old.size > 0 && !madeHere(old.bytes, kind)) throw new Error("There is already a document of that name that you did not make, or that was changed since. Save yours under a new name.");
        signal.throwIfAborted();
        const handle = await openFile(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o600);
        try {
          await handle.writeFile(content);
        } finally {
          await handle.close();
        }
        return edits ? `Changed ${edits.length} ${edits.length === 1 ? "place" : "places"} in ${parts.join("/")}.` : `Wrote ${Buffer.byteLength(content)} bytes to ${parts.join("/")}.`;
      },
    }),
  ].map(relativeErrors);
}
