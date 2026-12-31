// The Update button of the desktop app: downloads the newer installer from the GitHub release, checks it, and lets it
// replace this app and open it again.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Release, Updater } from "@opendual/host/updates";

const DOWNLOADS = "https://github.com/Gatt101/OpenDual/releases/download/";
const MAX_BYTES = 1024 ** 3;

/** The installer of a release for this computer, or an error that says why there is none. */
export function installerOf(release: Release) {
  const asset = release.assets.find(({ name }) => /^OpenDual-Setup-[A-Za-z0-9.-]+-x64\.exe$/.test(name));
  const sha256 = asset?.digest?.match(/^sha256:([0-9a-f]{64})$/)?.[1];
  if (!asset || !sha256 || !asset.browser_download_url.startsWith(DOWNLOADS)) throw new Error("This release has no installer that can be checked. Download it from GitHub instead.");
  return { name: basename(asset.name), url: asset.browser_download_url, size: asset.size, sha256 };
}

/** Saves the installer in `folder`. What is not exactly the file GitHub lists is removed and never run. */
export async function download({ name, url, size, sha256 }: ReturnType<typeof installerOf>, folder: string, seen: (percent: number) => void): Promise<string> {
  if (size > MAX_BYTES) throw new Error("The installer is larger than expected.");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, name);
  const response = await fetch(url, { signal: AbortSignal.timeout(30 * 60_000) });
  if (!response.ok || !response.body) throw new Error("The new version could not be downloaded. Try again in a few minutes.");
  const hash = createHash("sha256");
  let bytes = 0;
  const check = new Transform({ transform(chunk: Buffer, _encoding, done) {
    bytes += chunk.length;
    if (bytes > size) return done(new Error("The download is not the file GitHub lists, so it was not used."));
    hash.update(chunk);
    seen(Math.floor(bytes / size * 100));
    done(null, chunk);
  } });
  try {
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), check, createWriteStream(file));
    if (hash.digest("hex") !== sha256) throw new Error("The download is not the file GitHub lists, so it was not used.");
  } catch (error) {
    rmSync(file, { force: true });
    throw error;
  }
  return file;
}

export function desktopUpdater({ version, folder, quit }: { version: string; folder: string; quit(): void }): Updater {
  // What the last update left.
  try { rmSync(folder, { recursive: true, force: true }); } catch { /* still open; removed next time */ }
  let now: ReturnType<NonNullable<Updater["progress"]>> = { running: false };
  return {
    version,
    progress: () => now,
    start(release) {
      if (now.running) return;
      const installer = installerOf(release);
      now = { running: true, percent: 0 };
      void (async () => {
        const file = await download(installer, folder, (percent) => { now = { running: true, percent }; });
        // Without questions, over this install, and then it opens the app.
        const child = spawn(file, ["--updated", "/S", "--force-run"], { detached: true, stdio: "ignore" });
        await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
        child.unref();
        quit();
      })().catch((error: unknown) => { now = { running: false, problem: error instanceof Error ? error.message : "The update did not work." }; });
    },
  };
}
