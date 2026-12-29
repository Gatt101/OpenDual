// Whole files in and out of the project folder: a ZIP the owner attached goes in unpacked, and a file a bot made comes out.
import { constants } from "node:fs";
import { mkdir, type FileHandle } from "node:fs/promises";
import { basename, join } from "node:path";
import { guardedName } from "@opendual/protocol";
import { openZip } from "./documents/zip.ts";
import { locate, makeFolders, openFile, pinned, workspaceParts } from "./workspace.ts";

const FOLDER = "Attachments";
const MAX_FILES = 5_000;
/** Names Windows keeps for devices, whatever ending they have. */
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

/** A name every system can hold. */
const plainName = (name: string) => name.replace(/[<>:"|?*\p{Cc}]/gu, "_").slice(0, 120).trim().replace(/[. ]+$/, "");

/** Where a file from an archive goes, or undefined for one that is left out: a hidden file, or a path that leads elsewhere. */
function placeOf(name: string): string[] | undefined {
  if (/^(?:[\\/]|[a-z]:)/i.test(name) || name.startsWith("__MACOSX/")) return undefined;
  const parts = name.split(/[\\/]+/).map(plainName).filter(Boolean);
  if (name.split(/[\\/]+/).includes("..") || !parts.length || parts.some((part) => guardedName(part) || DEVICE.test(part))) return undefined;
  return parts;
}

/** Unpacks an archive into a new folder in the project. Everything is read before anything is saved, so a damaged one leaves nothing behind. */
export async function unpackZip(root: string, name: string, bytes: Buffer): Promise<{ folder: string; files: number }> {
  const files: { parts: string[]; data: Buffer }[] = [];
  try {
    const archive = openZip(bytes);
    if (archive.names.length > MAX_FILES) throw new Error(`The ZIP holds more than ${MAX_FILES} files.`);
    for (const entry of archive.names) {
      const parts = entry.endsWith("/") ? undefined : placeOf(entry);
      if (parts) files.push({ parts, data: archive.read(entry)! });
    }
  } catch (cause) {
    throw cause instanceof Error && /^The (?:file|ZIP) (?:is|holds) /.test(cause.message) ? cause : new Error("The file is damaged, or holds too much to unpack.", { cause });
  }
  if (!files.length) throw new Error("The ZIP holds no files that can be unpacked.");
  // Most archives hold one folder of the archive's own name.
  const top = files[0]!.parts[0]!;
  if (files.every(({ parts }) => parts.length > 1 && parts[0] === top)) for (const file of files) file.parts.shift();

  const wanted = plainName(basename(name.replaceAll("\\", "/")).replace(/\.zip$/i, "")).replace(/^[.~]+/, "") || "ZIP";
  await makeFolders(root, [FOLDER]);
  const attachments = await locate(root, FOLDER);
  // ponytail: attaching the same ZIP twice unpacks it twice, since a bot may have changed the first copy.
  let folder = wanted;
  for (let number = 2; ; number++) {
    try {
      await pinned(attachments, (at) => mkdir(join(at, folder)));
      break;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST") || number > 1_000) throw error;
      folder = `${wanted}-${number}`;
    }
  }
  for (const { parts, data } of files) {
    const path = [FOLDER, folder, ...parts];
    await makeFolders(root, path.slice(0, -1));
    const handle = await openFile(await locate(root, path.join("/")), constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o600);
    try {
      await handle.writeFile(data);
    } finally {
      await handle.close();
    }
  }
  return { folder: `${FOLDER}/${folder}`, files: files.length };
}

/** Opens one file of the project for the owner to save. The caller closes it. */
export async function openProjectFile(root: string, path: string): Promise<{ handle: FileHandle; name: string; size: number }> {
  const parts = workspaceParts(path);
  if (!parts.length) throw new Error("Name a file.");
  const handle = await openFile(await locate(root, parts.join("/")), constants.O_RDONLY);
  try {
    return { handle, name: parts.at(-1)!, size: (await handle.stat()).size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
