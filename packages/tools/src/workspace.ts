// Workspace file tools: read, list and write files under one root folder, and nowhere else.
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep, win32 } from "node:path";
import { defineTool, type Tool } from "@opendual/core/tools";
import { z } from "zod";

const MAX_READ_BYTES = 256 * 1024;
const MAX_WRITE_CHARS = 1024 * 1024;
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
// ponytail: checks happen before the open, so a process that swaps in a link in between can still win that race;
// O_NOFOLLOW closes it for the last name on POSIX. Move to openat-style walking if untrusted local processes matter.
async function locate(root: string, path: string): Promise<string> {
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
  if (!inside(root, await realpath(current))) throw new Error("The path leaves the workspace.");
  return current;
}

async function regularFile(path: string) {
  const info = await lstat(path);
  if (!info.isFile()) throw new Error("Not a regular file.");
  if (info.nlink > 1) throw new Error("Files with more than one hard link are not used.");
  return info;
}

export function workspaceTools(root: string): Tool[] {
  // The root itself is resolved once, so a link in the owner's chosen path is fine; links inside it are not.
  const realRoot = mkdir(root, { recursive: true }).then(() => realpath(root));
  // Each tool awaits it and reports the failure; this keeps it from counting as unhandled before the first call.
  realRoot.catch(() => {});
  const nofollow = constants.O_NOFOLLOW ?? 0;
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
    defineTool({
      name: "read_file",
      description: `Read a text file from the owner's workspace folder. Returns at most ${MAX_READ_BYTES / 1024} KB.`,
      actionClass: "read",
      input: z.object({ path: pathInput }),
      run: async ({ path }) => {
        const file = await locate(await realRoot, path);
        const info = await regularFile(file);
        const handle = await open(file, constants.O_RDONLY | nofollow);
        try {
          const buffer = Buffer.alloc(Math.min(info.size, MAX_READ_BYTES));
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
          const bytes = buffer.subarray(0, bytesRead);
          if (bytes.includes(0)) return `Binary file, ${info.size} bytes. Not shown.`;
          const text = bytes.toString("utf8");
          return info.size > bytesRead ? `${text}\n[cut: the file has ${info.size - bytesRead} more bytes]` : text;
        } finally {
          await handle.close();
        }
      },
    }),
    defineTool({
      name: "list_files",
      description: "List one folder of the owner's workspace. Folders end with /.",
      actionClass: "read",
      input: z.object({ path: pathInput.default(".") }),
      run: async ({ path }) => {
        const folder = await locate(await realRoot, path);
        const entries = await readdir(folder, { withFileTypes: true });
        const names = entries.slice(0, MAX_LIST_ENTRIES).map((entry) =>
          entry.isDirectory() ? `${entry.name}/` : entry.isSymbolicLink() ? `${entry.name} (link, not followed)` : entry.name);
        if (entries.length > MAX_LIST_ENTRIES) names.push(`[${entries.length - MAX_LIST_ENTRIES} more entries not shown]`);
        return names.length ? names.join("\n") : "(empty folder)";
      },
    }),
    defineTool({
      name: "write_file",
      description: "Create or replace a text file in the owner's workspace folder. Missing folders are created.",
      actionClass: "write",
      input: z.object({ path: pathInput, content: z.string().max(MAX_WRITE_CHARS) }),
      run: async ({ path, content }, { signal }) => {
        const root = await realRoot;
        const parts = workspaceParts(path);
        if (!parts.length) throw new Error("Name a file to write.");
        const parent = await locate(root, parts.slice(0, -1).join("/") || ".");
        await mkdir(parent, { recursive: true });
        // Check again now that the folders exist: none of them may be a link.
        const file = await locate(root, path);
        try {
          await regularFile(file);
        } catch (error) {
          if (!missing(error)) throw error;
        }
        signal.throwIfAborted();
        const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | nofollow, 0o600);
        try {
          await handle.writeFile(content, "utf8");
        } finally {
          await handle.close();
        }
        return `Wrote ${Buffer.byteLength(content)} bytes to ${parts.join("/")}.`;
      },
    }),
  ].map(relativeErrors);
}
