// Copies of the project folder from before each request that changed it, so a bot can put files back. They are kept in
// OpenDual's own data, which bots' commands cannot reach. A copy holds only what changed since the one before it.
import { createHash, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineTool, type Tool } from "@opendual/core/tools";
import { z } from "zod";
import { locate, makeFolders, openFile, pinned, workspaceParts } from "./workspace.ts";

/** Installed or generated again by a command, and large. */
const LEFT_OUT = new Set(["node_modules", "__pycache__", "venv", ".venv", ".cache"]);
const MB = 1024 * 1024;
export const HISTORY_LIMITS = { copies: 20, fileBytes: 200 * MB, totalBytes: 2048 * MB, freeBytes: 1024 * MB, files: 50_000, ms: 60_000 };

/** `stamp` changes whenever the file does, so one that has the same is not read again. */
interface Entry { hash: string; size: number; mode: number; stamp: string }
interface Copy { files: Map<string, Entry>; missed: string[] }
interface Found { path: string; info: BigIntStats }
/** `tag` stands for the folder it is a copy of: the owner may choose another one, and come back. */
interface Listed { id: string; at: number; tag: string; run: string }

const stampOf = (info: BigIntStats) => [info.ino, info.size, info.mtimeNs, info.ctimeNs].join("-");

const sameFiles = (left: Copy, right: Copy) => left.files.size === right.files.size && left.missed.join("\0") === right.missed.join("\0")
  && [...left.files].every(([path, { hash }]) => right.files.get(path)?.hash === hash);

export class FileHistory {
  private readonly root: string;
  private readonly dir: string;
  private readonly tag: string;
  private readonly limits: typeof HISTORY_LIMITS;
  private queue: Promise<unknown> = Promise.resolve();
  private total: number | undefined;

  constructor(root: string, dir: string, limits: Partial<typeof HISTORY_LIMITS> = {}) {
    this.root = root;
    this.dir = dir;
    this.tag = createHash("sha256").update(root).digest("hex").slice(0, 12);
    this.limits = { ...HISTORY_LIMITS, ...limits };
  }

  /** Keeps the project as it is now, once for each run. */
  before(run: string): Promise<void> {
    return this.inTurn(async () => {
      if (!(await this.list()).some((copy) => copy.run === run)) await this.take(run);
    });
  }

  /** The copies of this folder, newest first. */
  async list(): Promise<Listed[]> {
    return (await this.all()).filter(({ tag }) => tag === this.tag);
  }

  /**
   * Puts back what was changed or deleted since a copy, all of it or under one path. Files made since stay, and the
   * project as it is now is kept first, so this can be undone as well.
   */
  restore(id: string, path = "."): Promise<{ back: string[]; failed: string[]; missed: string[] }> {
    return this.inTurn(async () => {
      const wanted = (await this.list()).find((copy) => copy.id === id);
      const copy = wanted && await this.read(wanted);
      if (!copy) throw new Error("There is no such copy. Call undo_files without an id to see the ones there are.");
      const under = workspaceParts(path).join("/");
      const inside = (file: string) => !under || file === under || file.startsWith(`${under}/`);
      const now = await this.take(`undo-${randomUUID()}`, id);
      const back: string[] = [];
      const failed: string[] = [];
      for (const [file, entry] of copy.files) {
        if (!inside(file) || now.files.get(file)?.hash === entry.hash) continue;
        // What is there now could not be kept, so it is not written over.
        const done = !now.missed.includes(file) && await this.putBack(file, entry, now.files.has(file)).then(() => true, () => false);
        (done ? back : failed).push(file);
      }
      return { back, failed, missed: copy.missed.filter(inside) };
    });
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }

  private async all(): Promise<Listed[]> {
    const names = await readdir(this.dir).catch(() => []);
    return names.flatMap((name) => {
      const [, id, tag, run] = /^([0-9a-z]+)_([0-9a-f]+)_([\w-]+)\.json$/.exec(name) ?? [];
      return id && tag && run ? [{ id, at: Number.parseInt(id, 36), tag, run }] : [];
    }).sort((left, right) => right.at - left.at);
  }

  private file = ({ id, tag, run }: Omit<Listed, "at">) => join(this.dir, `${id}_${tag}_${run}.json`);
  private blob = (hash: string) => join(this.dir, "files", hash);

  private async read(listed: Listed): Promise<Copy | undefined> {
    const text = await readFile(this.file(listed), "utf8").catch(() => undefined);
    if (!text) return undefined;
    const { files, missed } = JSON.parse(text) as { files: [string, Entry][]; missed: string[] };
    return { files: new Map(files), missed };
  }

  private async take(run: string, keep?: string): Promise<Copy> {
    const until = Date.now() + this.limits.ms;
    await mkdir(join(this.dir, "files"), { recursive: true, mode: 0o700 });
    const [newest] = await this.list();
    const last = newest && await this.read(newest);
    const copy: Copy = { files: new Map(), missed: [] };
    const spare = [newest?.id, keep];
    this.total ??= await this.size();
    const { bavail, bsize } = await statfs(this.dir);
    const most = Math.min(this.limits.totalBytes, this.total + bavail * bsize - this.limits.freeBytes);

    // Small ones first: those are what people write, and the large ones are mostly made from them.
    const found = (await this.walk()).sort((left, right) => Number(left.info.size - right.info.size));
    for (const { path, info } of found) {
      const stamp = stampOf(info);
      const before = last?.files.get(path);
      if (before?.stamp === stamp) { copy.files.set(path, before); continue; }
      const size = Number(info.size);
      // Older copies make room, but never for the one they are needed by.
      while (this.total + size > most && size <= this.limits.fileBytes && await this.dropOldest(copy, spare)) { /* until it fits */ }
      const hash = size <= this.limits.fileBytes && this.total + size <= most && Date.now() < until ? await this.store(path).catch(() => undefined) : undefined;
      if (hash) copy.files.set(path, { hash, size, mode: Number(info.mode) & 0o777, stamp });
      else copy.missed.push(path);
    }
    const id = Math.max(Date.now(), ((await this.all())[0]?.at ?? 0) + 1).toString(36);
    const body = JSON.stringify({ files: [...copy.files], missed: copy.missed });
    await writeFile(join(this.dir, "new"), body, { mode: 0o600 });
    await rename(join(this.dir, "new"), this.file({ id, tag: this.tag, run }));
    // Requests that change nothing must not push out the copies that matter.
    if (newest && last && newest.id !== keep && sameFiles(last, copy)) await rm(this.file(newest));
    while ((await this.all()).length > this.limits.copies && await this.dropOldest(copy, [id, keep])) { /* until few enough */ }
    return copy;
  }

  private async walk(): Promise<Found[]> {
    const found: Found[] = [];
    const into = async (folder: string, prefix: string): Promise<void> => {
      const entries = await pinned(folder, async (at) => Promise.all((await readdir(at, { withFileTypes: true })).map(async (entry) => ({
        entry, info: entry.isFile() ? await lstat(join(at, entry.name), { bigint: true }).catch(() => undefined) : undefined,
      })))).catch((error: unknown) => { if (prefix) return []; throw error; });
      for (const { entry, info } of entries) {
        const path = prefix + entry.name;
        if (entry.isDirectory()) { if (!LEFT_OUT.has(entry.name)) await into(join(folder, entry.name), `${path}/`); } else if (info?.isFile()) found.push({ path, info });
        if (found.length > this.limits.files) throw new Error(`The project folder holds more than ${this.limits.files} files.`);
      }
    };
    await into(this.root, "");
    return found;
  }

  /** Copies one file under the name of its contents, which two copies of it share. */
  private async store(path: string): Promise<string> {
    const source = await openFile(await locate(this.root, path), constants.O_RDONLY);
    const temporary = join(this.dir, "files", "new");
    try {
      const target = await open(temporary, "w", 0o600);
      const hash = createHash("sha256");
      let bytes = 0;
      try {
        for await (const chunk of source.createReadStream({ autoClose: false }) as AsyncIterable<Buffer>) {
          if ((bytes += chunk.length) > this.limits.fileBytes) throw new Error("The file is growing.");
          hash.update(chunk);
          await target.writeFile(chunk);
        }
      } finally {
        await target.close();
      }
      const name = hash.digest("hex");
      if (!await stat(this.blob(name)).catch(() => undefined)) this.total! += bytes;
      await rename(temporary, this.blob(name));
      return name;
    } finally {
      await source.close();
    }
  }

  /** Without `over`, a file that turns out to be there after all is left alone. */
  private async putBack(path: string, { hash, mode }: Entry, over: boolean): Promise<void> {
    const source = await open(this.blob(hash), "r");
    try {
      await makeFolders(this.root, path.split("/").slice(0, -1));
      const target = await openFile(await locate(this.root, path), constants.O_WRONLY | constants.O_CREAT | (over ? 0 : constants.O_EXCL), 0o600);
      try {
        await target.truncate(); // only now that openFile has checked what it is
        for await (const chunk of source.createReadStream({ autoClose: false }) as AsyncIterable<Buffer>) await target.writeFile(chunk);
        await target.chmod(mode);
      } finally {
        await target.close();
      }
    } finally {
      await source.close();
    }
  }

  /** Forgets the oldest copy and every file that only it had. False when there is none to spare. */
  private async dropOldest(current: Copy, spare: readonly (string | undefined)[]): Promise<boolean> {
    const copies = await this.all();
    const oldest = copies.findLast(({ id }) => !spare.includes(id));
    if (!oldest) return false;
    await rm(this.file(oldest));
    const used = new Set([...current.files.values()].map(({ hash }) => hash));
    for (const copy of copies) if (copy !== oldest) for (const { hash } of (await this.read(copy))?.files.values() ?? []) used.add(hash);
    for (const name of await readdir(join(this.dir, "files"))) if (!used.has(name)) await rm(this.blob(name));
    this.total = await this.size();
    return true;
  }

  private async size(): Promise<number> {
    let sum = 0;
    for (const name of await readdir(join(this.dir, "files"))) sum += (await stat(this.blob(name))).size;
    return sum;
  }
}

/** The same tool, but the project is kept as it was before the first change of each run. */
export function keepingHistory(tool: Tool, history: FileHistory, warn: (problem: string) => void): Tool {
  return {
    ...tool,
    timeoutMs: (tool.timeoutMs ?? 120_000) + HISTORY_LIMITS.ms * 2,
    run: async (input, context) => {
      // Work goes on without a copy: a full disk must not stop a bot from freeing it.
      if (context.runId) await history.before(context.runId).catch((error: unknown) => warn(`The project was not kept before a change: ${error instanceof Error ? error.message : String(error)}`));
      context.signal.throwIfAborted();
      return tool.run(input, context);
    },
  };
}

const some = (files: readonly string[]) => files.slice(0, 50).join("\n") + (files.length > 50 ? `\n(and ${files.length - 50} more)` : "");

export function undoFilesTool(history: FileHistory): Tool {
  return defineTool({
    name: "undo_files",
    description: "Put project files back as they were before a request changed or deleted them. OpenDual keeps the folder as it was before each of the latest requests that changed it. "
      + "Without a copy, lists the ones there are. Files made since then stay, and the undo can be undone. Give a path to put back only one file or folder. "
      + "Links and installed packages, such as node_modules, are not kept.",
    actionClass: "write",
    timeoutMs: 10 * 60_000,
    input: z.object({
      copy: z.string().regex(/^[0-9a-z]{1,20}$/).optional().describe("The copy to go back to, from the list"),
      path: z.string().min(1).max(1024).default(".").describe("Only this file or folder, relative to the project folder"),
    }),
    run: async ({ copy, path }, { runId }) => {
      if (!copy) {
        const copies = await history.list();
        return copies.length ? `The project as it was, newest first:\n${copies.map(({ id, at, run }) =>
          `${id}: ${new Date(at).toISOString()}, before ${run === runId ? "the first change of this request" : run.startsWith("undo-") ? "an undo" : "a request"}`).join("\n")}`
          : "Nothing has been kept yet. The first copy is made before the next change.";
      }
      const { back, failed, missed } = await history.restore(copy, path);
      return [
        back.length ? `Put back:\n${some(back)}` : failed.length ? "Nothing was put back." : "Nothing to put back: every file kept then is still the same.",
        failed.length ? `Could not be put back, and left as they are:\n${some(failed)}` : "",
        missed.length ? `Not in that copy, because they were too large or could not be read then:\n${some(missed)}` : "",
      ].filter(Boolean).join("\n\n");
    },
  });
}
