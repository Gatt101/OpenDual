import { chmodSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { restrictWindowsAccess } from "./windows-acl.ts";

/** Marks a directory the host created or adopted, so later unknown files in it do not block startup. */
const MARKER = ".opendual-data";

const runtimeFiles = new Set([
  MARKER, "notes.md", "events.jsonl", "host-token", "tools.json", "owner.md", "keys.json", "setup.json",
  "host.sqlite", "host.sqlite-wal", "host.sqlite-shm", "host.sqlite-journal",
  "host-lock.sqlite", "host-lock.sqlite-wal", "host-lock.sqlite-shm", "host-lock.sqlite-journal",
]);

/** Folders the host keeps in its data directory (Codex's own sign-in), made before the host first starts on a server. */
const runtimeFolders = new Set(["codex"]);

/** Files an operating system drops into folders on its own; they never make a folder someone else's. */
const systemFiles = new Set(["desktop.ini", "thumbs.db", ".ds_store"]);

/** Protect both new files and data left by older OpenDual versions before opening it. */
export function prepareDataDirectory(path: string): void {
  const directory = resolve(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  if (!info.isDirectory()) throw new Error("The OpenDual data directory must be a real directory.");

  // Restricting a directory restricts everything in it, so an unmarked one is adopted only if it holds nothing
  // but OpenDual's own files. A marked one is ours: unknown files there (an editor backup, a newer version's
  // file) are left alone instead of blocking startup.
  let entries = readdirSync(directory);
  if (!entries.includes(MARKER)) {
    if (entries.some((name) => !runtimeFiles.has(name) && !runtimeFolders.has(name) && !systemFiles.has(name.toLowerCase()))) {
      throw new Error("Choose a dedicated OpenDual data directory before changing its access permissions.");
    }
    try {
      writeFileSync(join(directory, MARKER), "This directory holds OpenDual's private data.\n", { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
    entries = readdirSync(directory);
  }
  // Only OpenDual's own files are checked and restricted one by one. Others are covered by the directory's
  // restrictions (inherited on Windows, unreachable through a 0700 directory elsewhere).
  const files = entries.filter((name) => runtimeFiles.has(name)).map((name) => join(directory, name));
  const uid = process.getuid?.();
  if (uid !== undefined && info.uid !== uid) throw new Error("The OpenDual data directory must belong to the current user.");
  for (const file of files) {
    const entry = lstatSync(file);
    if (!entry.isFile() || entry.nlink !== 1 || (uid !== undefined && entry.uid !== uid)) {
      throw new Error("OpenDual data files must be owned regular files without links.");
    }
  }

  if (process.platform === "win32") {
    restrictWindowsAccess([directory, ...files]);
    return;
  }

  chmodSync(directory, 0o700);
  for (const file of files) chmodSync(file, 0o600);
}
