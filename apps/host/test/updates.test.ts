import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ownerControls, type OwnerControlOptions } from "../src/owner-controls.ts";
import { forgetRelease, isNewer, newestRelease, serverUpdater, type Updater } from "../src/updates.ts";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "opendual-updates-")); forgetRelease(); });
afterEach(async () => { vi.unstubAllGlobals(); await rm(dir, { recursive: true, force: true }); });

const release = (tag: string, prerelease = true) => ({ tag_name: tag, prerelease, draft: false, assets: [] });
const github = (...releases: unknown[]) => { const fetch = vi.fn(async () => Response.json(releases)); vi.stubGlobal("fetch", fetch); return fetch; };
const controls = (updater: Updater, busy = async () => false) =>
  ownerControls({ dataDir: dir, vault: {} as OwnerControlOptions["vault"], updater, busy, restart: async () => {} });

it("orders versions, with a full release after its betas", () => {
  for (const [newer, older] of [["0.1.0-beta.3", "0.1.0-beta.2"], ["0.1.0-beta.10", "0.1.0-beta.9"], ["0.1.0", "0.1.0-beta.9"], ["0.10.0", "0.9.5"], ["v0.2.0-beta.1", "0.1.0"]] as const) {
    expect(isNewer(newer, older)).toBe(true);
    expect(isNewer(older, newer)).toBe(false);
  }
  expect(isNewer("0.1.0", "v0.1.0")).toBe(false);
});

it("takes the newest full release, or a beta while there is none, and asks GitHub once", async () => {
  const fetch = github({ ...release("v0.3.0"), draft: true }, release("v0.2.0-beta.1"), release("v0.1.0", false));
  expect((await newestRelease()).tag_name).toBe("v0.1.0");
  await newestRelease();
  expect(fetch).toHaveBeenCalledTimes(1);
  forgetRelease();
  github(release("v0.2.0-beta.2"), release("v0.2.0-beta.1"));
  expect((await newestRelease()).tag_name).toBe("v0.2.0-beta.2");
});

it("asks the server for an update with an empty file, and tells how it goes", async () => {
  github(release("v0.1.0-beta.3"));
  const [request, reports] = [join(dir, "update-requested"), join(dir, "updates")];
  mkdirSync(reports);
  const { update, startUpdate } = controls(serverUpdater(dir, reports, "0.1.0-beta.2"));
  // Before the server watches for it, only the command works.
  expect(await update()).toEqual({ version: "0.1.0-beta.2", latest: "0.1.0-beta.3", available: true, button: false, manual: "sudo opendual update", running: false });
  await expect(startUpdate()).rejects.toThrow("Run: sudo opendual update");
  expect(existsSync(request)).toBe(false);

  writeFileSync(join(reports, "ready"), "");
  expect(await startUpdate()).toMatchObject({ button: true, running: true });
  expect(existsSync(request)).toBe(true);
  utimesSync(request, new Date(0), new Date(0));
  expect(await update()).toMatchObject({ running: false, problem: expect.stringContaining("did not start") });

  rmSync(request);
  writeFileSync(join(reports, "status"), "updating\n");
  expect(await update()).toMatchObject({ running: true });
  writeFileSync(join(reports, "status"), "failed\nThe disk is full.\n");
  expect(await update()).toMatchObject({ running: false, available: true, problem: "The last update did not work. The disk is full." });
});

it("does not start without a newer version, over work under way, or without GitHub", async () => {
  const start = vi.fn();
  github(release("v0.1.0-beta.3"));
  await expect(controls({ version: "0.1.0-beta.3", start }).startUpdate()).rejects.toThrow("newest version");
  await expect(controls({ version: "0.1.0-beta.2", start }, async () => true).startUpdate()).rejects.toThrow("still working");
  expect(start).not.toHaveBeenCalled();
  // One that is broken can still be updated.
  await controls({ version: "0.1.0-beta.2", start }, async () => { throw new Error("not running"); }).startUpdate();
  expect(start).toHaveBeenCalledOnce();
  forgetRelease();
  vi.stubGlobal("fetch", async () => new Response("", { status: 403 }));
  expect(await controls({ version: "0.1.0-beta.2", start }).update()).toMatchObject({ latest: null, available: false, problem: expect.stringContaining("GitHub") });
});
