import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { writeZip } from "../src/documents/zip.ts";
import { openProjectFile, unpackZip } from "../src/project-files.ts";
import { pinned } from "../src/workspace.ts";

let dir: string;
let root: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "opendual-files-")));
  root = join(dir, "project");
  await mkdir(root);
});
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

it("unpacks everything in a ZIP, each time into a folder of its own", async () => {
  const zip = writeZip({ "motion/SKILL.md": "# Motion", "motion/assets/logo.png": "\u0000binary", "motion/scripts/render.mjs": "render()" });
  expect(await unpackZip(root, "C:\\Downloads\\motion skill.ZIP", zip)).toEqual({ folder: "Attachments/motion skill", files: 3 });
  expect(await readFile(join(root, "Attachments/motion skill/assets/logo.png"), "utf8")).toBe("\u0000binary");
  await writeFile(join(root, "Attachments/motion skill/SKILL.md"), "changed by a bot");
  expect(await unpackZip(root, "motion skill.zip", zip)).toMatchObject({ folder: "Attachments/motion skill-2" });
  expect(await readFile(join(root, "Attachments/motion skill/SKILL.md"), "utf8")).toBe("changed by a bot");
});

it("never writes outside its own folder, and leaves out hidden and device files", async () => {
  const zip = writeZip({
    "ok.txt": "ok", "../../escaped.txt": "x", "a/../../../escaped.txt": "x", "/escaped.txt": "x", "C:\\escaped.txt": "x", "..\\escaped.txt": "x",
    ".git/hooks/pre-commit": "x", "a/.env": "x", "nul.txt": "x", "__MACOSX/ok.txt": "x", "what?.txt": "renamed",
  });
  expect(await unpackZip(root, "../../../.hidden.zip", zip)).toEqual({ folder: "Attachments/hidden", files: 2 });
  expect(await readdir(dir)).toEqual(["project"]);
  expect((await readdir(root, { recursive: true })).map((name) => name.replaceAll("\\", "/")).toSorted())
    .toEqual(["Attachments", "Attachments/hidden", "Attachments/hidden/ok.txt", "Attachments/hidden/what_.txt"]);
});

it("saves nothing from a damaged ZIP, and nothing through a link", async () => {
  const zip = writeZip({ "a.txt": "a".repeat(5_000), "b.txt": "b" });
  await expect(unpackZip(root, "broken.zip", zip.subarray(0, 40))).rejects.toThrow("damaged");
  const flipped = Buffer.from(zip);
  flipped.fill(0xff, 40, 44); // inside the first file
  await expect(unpackZip(root, "broken.zip", flipped)).rejects.toThrow("damaged");
  expect(await readdir(root)).toEqual([]);
  const elsewhere = join(dir, "elsewhere");
  await mkdir(elsewhere);
  await symlink(elsewhere, join(root, "Attachments"), "junction");
  await expect(unpackZip(root, "a.zip", zip)).rejects.toThrow("Links are not followed");
  expect(await readdir(elsewhere)).toEqual([]);
});

it("opens a finished file for the owner, and only one inside the project", async () => {
  await writeFile(join(dir, "secret.txt"), "secret");
  await writeFile(join(root, "film.mp4"), "a film");
  const { handle, name, size } = await openProjectFile(root, "film.mp4");
  expect([name, size, await handle.readFile("utf8")]).toEqual(["film.mp4", 6, "a film"]);
  await handle.close();
  for (const path of ["../secret.txt", join(dir, "secret.txt"), ".", "", "gone.mp4"]) await expect(openProjectFile(root, path), path).rejects.toThrow();
});

// Short names such as RUNNER~1 cannot be made on every disk. A folder reached by another name is the same case.
it.runIf(process.platform === "win32")("works in a project folder that Windows also knows by another name", async () => {
  await symlink(dir, `${dir}-2`, "junction");
  try {
    const other = join(`${dir}-2`, "project");
    expect(await unpackZip(other, "a.zip", writeZip({ "a.txt": "a" }))).toEqual({ folder: "Attachments/a", files: 1 });
    await (await openProjectFile(other, "Attachments/a/a.txt")).handle.close();
  } finally {
    await rm(`${dir}-2`);
  }
});

it.runIf(process.platform === "linux")("refuses a project folder that was itself swapped for a link", async () => {
  await writeFile(join(dir, "secret.txt"), "secret");
  await symlink(dir, join(root, "swapped"));
  await expect(openProjectFile(join(root, "swapped"), "secret.txt")).rejects.toThrow("ENOTDIR"); // a link is not opened as a folder
  await expect(unpackZip(join(root, "swapped"), "a.zip", writeZip({ "a.txt": "a" }))).rejects.toThrow("ENOTDIR");
});

it.runIf(process.platform === "linux")("notices a folder that was swapped for a link after it was checked", async () => {
  await symlink(dir, join(root, "swapped"));
  await expect(pinned(join(root, "swapped"), (at) => readdir(at))).rejects.toThrow();
  expect(await pinned(root, (at) => readdir(at))).toEqual(["swapped"]);
});
