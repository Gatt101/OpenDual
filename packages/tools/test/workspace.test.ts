import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Tool } from "@opendual/core/tools";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { workspaceParts, workspaceTools } from "../src/workspace.ts";

let base: string;
let root: string;
let tools: Map<string, Tool>;
const signal = new AbortController().signal;
const use = async (name: string, input: unknown) => {
  const tool = tools.get(name)!;
  return tool.run(tool.input.parse(input), { signal });
};

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "opendual-workspace-"));
  root = join(base, "workspace");
  mkdirSync(join(base, "outside"));
  writeFileSync(join(base, "outside", "secret.txt"), "secret");
  tools = new Map(workspaceTools(root).map((tool) => [tool.name, tool]));
  // A junction on Windows and a directory link elsewhere; neither needs admin rights.
  await use("list_files", {});
  symlinkSync(join(base, "outside"), join(root, "escape"), "junction");
  writeFileSync(join(base, "outside", "linked.txt"), "linked");
  linkSync(join(base, "outside", "linked.txt"), join(root, "hardlink.txt"));
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("workspace tools", () => {
  it("writes, reads and lists files inside the workspace", async () => {
    expect(await use("write_file", { path: "notes/today.md", content: "hello" })).toBe("Wrote 5 bytes to notes/today.md.");
    expect(await use("read_file", { path: "notes/today.md" })).toBe("hello");
    expect(await use("read_file", { path: "./notes\\today.md" })).toBe("hello");
    expect(await use("list_files", { path: "notes" })).toBe("today.md");
    expect(await use("list_files", {})).toContain("notes/");
    expect(await use("list_files", {})).toContain("escape (link, not followed)");
  });

  it.each([
    "../outside/secret.txt", "..\\outside\\secret.txt", "notes/../../outside/secret.txt", ".. /outside/secret.txt",
    ".../outside", "/etc/passwd", "\\\\server\\share\\file", "C:\\Windows\\win.ini", "C:file", "notes/today.md:stream", "a\0b",
  ])("rejects the path %j for every tool", async (path) => {
    for (const [name, input] of [
      ["read_file", { path }], ["list_files", { path }], ["write_file", { path, content: "x" }],
    ] as const) {
      await expect(use(name, input), `${name} ${path}`).rejects.toThrow();
    }
  });

  it("does not follow links out of the workspace", async () => {
    await expect(use("read_file", { path: "escape/secret.txt" })).rejects.toThrow("Links are not followed");
    await expect(use("list_files", { path: "escape" })).rejects.toThrow("Links are not followed");
    await expect(use("write_file", { path: "escape/new.txt", content: "x" })).rejects.toThrow("Links are not followed");
    await expect(readFile(join(base, "outside", "new.txt"))).rejects.toThrow();
  });

  it("refuses hard-linked files", async () => {
    await expect(use("read_file", { path: "hardlink.txt" })).rejects.toThrow("hard link");
    await expect(use("write_file", { path: "hardlink.txt", content: "changed" })).rejects.toThrow("hard link");
    expect(await readFile(join(base, "outside", "linked.txt"), "utf8")).toBe("linked");
  });

  it("keeps the host's folders out of error messages", async () => {
    for (const [name, input] of [["read_file", { path: "missing.txt" }], ["list_files", { path: "missing" }]] as const) {
      const error = await use(name, input).then(() => undefined, (caught: Error) => caught);
      expect(error?.message).toContain("missing");
      expect(error?.message).not.toContain("opendual-workspace-");
    }
  });

  it("splits plain relative paths", () => {
    expect(workspaceParts("a//b/./c")).toEqual(["a", "b", "c"]);
    expect(workspaceParts(".")).toEqual([]);
  });
});
