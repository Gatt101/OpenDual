import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgent } from "@opendual/core/loop";
import { DEFAULT_POLICY } from "@opendual/core/policy";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import type { Tool } from "@opendual/core/tools";
import { DEFAULT_LIMITS } from "@opendual/core/types";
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

  it("shows the model a picture, but not a fake or an oversized one", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    writeFileSync(join(root, "frame.png"), png);
    writeFileSync(join(root, "notes.png"), "plain words");
    writeFileSync(join(root, "huge.jpg"), Buffer.concat([Buffer.from("ffd8ff", "hex"), Buffer.alloc(400_000)]));
    const shown: unknown[] = [];
    const look = (path: string) => tools.get("read_file")!.run({ path }, { signal, show: (picture) => shown.push(picture) });
    expect(await look("frame.png")).toBe("The picture frame.png (16 bytes):");
    expect(shown).toEqual([{ mediaType: "image/png", data: png.toString("base64") }]);
    expect(await look("notes.png")).toBe("plain words");
    await expect(look("huge.jpg")).rejects.toThrow(/391 KB[\s\S]*smaller/);
    expect(shown).toHaveLength(1);
    expect(await use("read_file", { path: "frame.png" })).toMatch(/^Binary file/); // nobody there to look at it
  });

  it("reads a long file in parts that together are the whole file", async () => {
    const text = Array.from({ length: 6000 }, (_, index) => `line ${index + 1} of the report`).join("\n");
    await use("write_file", { path: "long.txt", content: text });
    const parts: string[] = [];
    for (let fromLine = 1; ;) {
      const part = await use("read_file", { path: "long.txt", fromLine }) as string;
      expect(part.length).toBeLessThan(DEFAULT_LIMITS.maxToolResultChars);
      const next = part.match(/\n\[cut: .*fromLine (\d+)\]$/);
      parts.push(next ? part.slice(0, next.index) : part);
      if (!next) break;
      fromLine = Number(next[1]);
    }
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join("\n")).toBe(text);
    expect(await use("read_file", { path: "long.txt", fromLine: 9000 })).toBe("The file has 6000 lines.");
    await use("write_file", { path: "wide.txt", content: `${"x".repeat(19_000)}\nnext` });
    expect(await use("read_file", { path: "wide.txt" })).toMatch(/\[cut: line 1 is too long to show whole; 1 more lines; read on with fromLine 2\]$/);
  });

  it("finds text in files, but not in hidden files, packages or links", async () => {
    await use("write_file", { path: "find/a.md", content: "first\nThe Launch date" });
    await use("write_file", { path: "find/deep/b.md", content: "launch again" });
    await use("write_file", { path: "find/.env", content: "LAUNCH_KEY=1" });
    await use("write_file", { path: "find/node_modules/x.js", content: "launch" });
    expect(await use("read_file", { path: "find", search: "LAUNCH" })).toBe("find/a.md:2: The Launch date\nfind/deep/b.md:1: launch again");
    expect(await use("read_file", { path: "find/a.md", search: "launch" })).toBe("find/a.md:2: The Launch date");
    expect(await use("read_file", { path: ".", search: "linked" })).toContain("No matches"); // the hard link
    expect(await use("read_file", { path: ".", search: "secret" })).toContain("No matches"); // behind the folder link
    await expect(use("read_file", { path: "../outside", search: "secret" })).rejects.toThrow();
    await use("write_file", { path: "many.txt", content: "same\n".repeat(150) });
    expect(await use("read_file", { path: "many.txt", search: "same" })).toContain("stopped after 60 matches");
    const deep = `${"long-folder-name/".repeat(9)}x.txt`;
    await use("write_file", { path: deep, content: `${"same ".repeat(60)}\n`.repeat(70) });
    const wide = await use("read_file", { path: deep, search: "same" }) as string;
    expect(wide.length).toBeLessThan(DEFAULT_LIMITS.maxToolResultChars);
    expect(wide).toMatch(/\[stopped after \d+ matches: .*\]$/);
  });

  it("changes part of a file, and nothing when an edit is unclear", async () => {
    const file = "edit.txt";
    await use("write_file", { path: file, content: "one\r\ntwo\r\nthree\r\ntwo" });
    const edit = (...edits: { find: string; replace: string }[]) => use("write_file", { path: file, edits });
    await expect(edit({ find: "two", replace: "2" })).rejects.toThrow("more than once");
    await expect(edit({ find: "one", replace: "1" }, { find: "missing", replace: "" })).rejects.toThrow("Edit 2: the text to replace is not in the file");
    expect(await readFile(join(root, file), "utf8")).toBe("one\r\ntwo\r\nthree\r\ntwo");
    expect(await edit({ find: "one\ntwo", replace: "one\n$& 2" })).toBe("Changed 1 place in edit.txt."); // Windows line ends stay
    expect(await readFile(join(root, file), "utf8")).toBe("one\r\n$& 2\r\nthree\r\ntwo");
    await use("write_file", { path: "mixed.txt", content: "a.b\nc\r\nd\ne" });
    await use("write_file", { path: "mixed.txt", edits: [{ find: "a.b\nc", replace: "1\n2" }, { find: "\nd", replace: "\n3" }] });
    expect(await readFile(join(root, "mixed.txt"), "utf8")).toBe("1\n2\r\n3\ne"); // each keeps the line ends it had
    await expect(use("write_file", { path: "mixed.txt", edits: [{ find: "1.2", replace: "" }] })).rejects.toThrow("not in the file"); // plain text, not a pattern
    await expect(use("write_file", { path: "mixed.txt", edits: [{ find: "x\n".repeat(6_000), replace: "" }] })).rejects.toThrow("too long");
    await use("write_file", { path: "largest.txt", content: `${"\n".repeat(999)}${"(".repeat(9_001)}` });
    expect(await use("write_file", { path: "largest.txt", edits: [{ find: `${"\n".repeat(999)}${"(".repeat(9_001)}`, replace: "" }] })).toContain("Changed 1 place");
    await use("write_file", { path: "twice.txt", content: "a\nb\r\na\r\nb" });
    await expect(use("write_file", { path: "twice.txt", edits: [{ find: "a\nb", replace: "" }] })).rejects.toThrow("more than once");
    await expect(use("write_file", { path: "none/new.txt", edits: [{ find: "a", replace: "b" }] })).rejects.toThrow("no such file");
    expect(await use("list_files", {})).not.toContain("none/");
    writeFileSync(join(root, "latin.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    await expect(use("write_file", { path: "latin.txt", edits: [{ find: "caf", replace: "x" }] })).rejects.toThrow("UTF-8");
    expect(() => tools.get("write_file")!.input.parse({ path: file })).toThrow("either content or edits");
    expect(() => tools.get("write_file")!.input.parse({ path: file, content: "a", edits: [{ find: "a", replace: "b" }] })).toThrow();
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

it("keeps both edits of one file made in the same turn, and reads back what was just saved", async () => {
  const root = await mkdtemp(join(base, "order-"));
  writeFileSync(join(root, "a.md"), "one\ntwo\n");
  const edit = (find: string) => ({ name: "write_file", input: { path: "a.md", edits: [{ find, replace: find.toUpperCase() }] } });
  const { added } = await runAgent({
    system: "", policy: { ...DEFAULT_POLICY, autoApprove: true }, tools: workspaceTools(root), history: [{ role: "user", content: "x" }],
    provider: scriptedProvider([call(edit("one"), edit("two"), { name: "read_file", input: { path: "a.md" } }), say("ok")]),
  });
  expect(await readFile(join(root, "a.md"), "utf8")).toBe("ONE\nTWO\n");
  expect(JSON.stringify(added[1]!.content)).toMatch(/ONE.*TWO/);
});
