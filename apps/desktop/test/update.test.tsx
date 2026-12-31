import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { download, installerOf } from "../src/main/update.ts";
import { matching } from "../src/renderer/settings.tsx";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "opendual-update-")); });
afterEach(async () => { vi.unstubAllGlobals(); await rm(dir, { recursive: true, force: true }); });

const bytes = Buffer.from("the installer");
const name = "OpenDual-Setup-0.1.0-beta.3-x64.exe";
const url = `https://github.com/Gatt101/OpenDual/releases/download/v0.1.0-beta.3/${name}`;
const release = (asset: object = {}) => ({ tag_name: "v0.1.0-beta.3", prerelease: true, draft: false, assets: [
  { name: `${name}.sha256`, browser_download_url: `${url}.sha256`, size: 1 },
  { name, browser_download_url: url, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, size: bytes.length, ...asset },
] });

it("keeps an installer only when it is the file the release lists", async () => {
  const served = vi.fn(async () => new Response(bytes));
  vi.stubGlobal("fetch", served);
  const seen: number[] = [];
  const file = await download(installerOf(release()), dir, (percent) => seen.push(percent));
  expect(served).toHaveBeenCalledWith(url, expect.anything());
  expect(await readFile(file)).toEqual(bytes);
  expect(seen.at(-1)).toBe(100);
  await rm(file);
  for (const other of ["the 1nstaller", "the installer, and more"]) {
    vi.stubGlobal("fetch", async () => new Response(other));
    await expect(download(installerOf(release()), dir, () => {})).rejects.toThrow("not the file GitHub lists");
    expect(readdirSync(dir)).toEqual([]);
  }
});

it("takes an installer only from this project's releases, and only with a checksum", () => {
  for (const asset of [{ digest: null }, { digest: "sha256:12" }, { browser_download_url: "https://example.com/x.exe" }, { name: "..\\OpenDual-Setup-1-x64.exe" }]) {
    expect(() => installerOf(release(asset))).toThrow("no installer that can be checked");
  }
  expect(existsSync(dir)).toBe(true);
});

it("lists Updates in every view, in the app and in a browser", () => {
  for (const view of ["easy", "standard", "advanced"] as const) for (const browser of [false, true]) {
    expect(matching("", false, browser, view).flatMap(({ sections }) => sections.map(({ id }) => id))).toContain("update");
  }
});
