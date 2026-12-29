// Undo for the project folder: what is kept before a change, what comes back, and what is never lost on the way.
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineTool } from "@opendual/core/tools";
import { FileHistory, keepingHistory, undoFilesTool, type HISTORY_LIMITS } from "../src/file-history.ts";

let dir: string;
let root: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "opendual-history-")));
  root = join(dir, "project");
  await mkdir(join(root, "src"), { recursive: true });
});
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

const history = (limits: Partial<typeof HISTORY_LIMITS> = {}) => new FileHistory(root, join(dir, "history"), { freeBytes: 0, ...limits });
const put = (path: string, text: string) => writeFile(join(root, path), text);
const get = (path: string) => readFile(join(root, path), "utf8");
const blobs = async () => (await readdir(join(dir, "history", "files"))).length;

it("puts back what a request changed or deleted, keeps what was made since, and can undo the undo", async () => {
  const kept = history();
  await put("a.txt", "one");
  await put("src/b.txt", "two");
  await kept.before("run-1");
  await put("a.txt", "broken");
  await kept.before("run-1"); // the same request: still the state from before it
  await rm(join(root, "src"), { recursive: true });
  await put("new.txt", "made since");
  const [copy] = await kept.list();
  expect(await kept.list()).toHaveLength(1);
  expect(await kept.restore(copy!.id)).toEqual({ back: expect.arrayContaining(["a.txt", "src/b.txt"]), failed: [], missed: [] });
  expect([await get("a.txt"), await get("src/b.txt"), await get("new.txt")]).toEqual(["one", "two", "made since"]);
  const undone = (await kept.list()).find(({ run }) => run.startsWith("undo-"))!;
  expect((await kept.restore(undone.id)).back).toEqual(["a.txt"]);
  expect(await get("a.txt")).toBe("broken");
});

it("puts back one folder alone, and refuses a path or copy that leads elsewhere", async () => {
  const kept = history();
  await put("a.txt", "one");
  await put("src/b.txt", "two");
  await kept.before("run");
  await put("a.txt", "x");
  await put("src/b.txt", "x");
  const [copy] = await kept.list();
  expect((await kept.restore(copy!.id, "src")).back).toEqual(["src/b.txt"]);
  expect(await get("a.txt")).toBe("x");
  await expect(kept.restore(copy!.id, "../history")).rejects.toThrow("go up");
  await expect(kept.restore("zzz")).rejects.toThrow("no such copy");
  // Another project folder has its own copies.
  expect(await new FileHistory(dir, join(dir, "history")).list()).toEqual([]);
});

it("never writes over something it could not keep first", async () => {
  const kept = history({ fileBytes: 10 });
  await put("a.txt", "small");
  await kept.before("run");
  await put("a.txt", "grown far too large to keep");
  const [copy] = await kept.list();
  expect(await kept.restore(copy!.id)).toEqual({ back: [], failed: ["a.txt"], missed: [] });
  expect(await get("a.txt")).toBe("grown far too large to keep");
  // A folder that cannot be read just then looks empty.
  await put("a.txt", "new");
  vi.spyOn(kept as unknown as { walk(): Promise<unknown[]> }, "walk").mockResolvedValueOnce([]);
  expect((await kept.restore(copy!.id)).failed).toEqual(["a.txt"]);
  expect(await get("a.txt")).toBe("new");
});

it("leaves out installed packages, and says which files were too large", async () => {
  const kept = history({ fileBytes: 10 });
  await mkdir(join(root, "node_modules"));
  await put("node_modules/x.js", "x");
  await put("film.mp4", "far too large to keep");
  await kept.before("run");
  const [copy] = await kept.list();
  expect(await kept.restore(copy!.id)).toEqual({ back: [], failed: [], missed: ["film.mp4"] });
  expect(await blobs()).toBe(0);
});

it("drops the oldest copies and their files, but not for requests that change nothing", async () => {
  const kept = history({ copies: 2 });
  for (const run of ["a", "b", "c"]) { await put("a.txt", run); await kept.before(run); }
  expect((await kept.list()).map(({ run }) => run)).toEqual(["c", "b"]);
  expect(await blobs()).toBe(2);
  await kept.before("d");
  await kept.before("e");
  expect((await kept.list()).map(({ run }) => run)).toEqual(["e", "b"]);

  const small = history({ totalBytes: 11 });
  await put("a.txt", "0123456789");
  await small.before("f");
  await small.before("g");
  expect((await small.restore((await small.list())[0]!.id)).missed).toEqual([]);
  expect(await blobs()).toBe(2); // "b" made room, and "c" is in the newest copy before it
});

it("keeps the project before a tool runs, and lets the bot list and use the copies", async () => {
  const kept = history();
  await put("a.txt", "one");
  const problems: string[] = [];
  const spoil = keepingHistory(defineTool({ name: "spoil", description: "", actionClass: "write", input: z.object({}), run: async () => { await put("a.txt", "x"); return "done"; } }), kept, (problem) => problems.push(problem));
  const context = { signal: new AbortController().signal, runId: "run" };
  const undo = undoFilesTool(kept);
  expect(await undo.run({ path: "." }, context)).toContain("Nothing has been kept");
  expect(await spoil.run({}, context)).toBe("done");
  const listed = String(await undo.run({ path: "." }, context));
  expect(listed).toContain("before the first change of this request");
  const copy = /^(\w+): /m.exec(listed)![1];
  expect(await undo.run({ copy, path: "." }, context)).toBe("Put back:\na.txt");
  expect(await get("a.txt")).toBe("one");
  expect(await undo.run({ copy, path: "." }, context)).toContain("Nothing to put back");
  // A folder too large to keep must not stop the work.
  const full = keepingHistory(spoil, history({ files: 0 }), (problem) => problems.push(problem));
  expect(await full.run({}, { ...context, runId: "other" })).toBe("done");
  expect(problems.join()).toContain("more than 0 files");
});
