// Whether a newer OpenDual is out, and how the owner gets it where this one runs. GitHub is asked only when the owner
// looks at Settings > Updates, never on its own.
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { UpdateState } from "@opendual/protocol/controls";
import { z } from "zod";

const RELEASES = "https://api.github.com/repos/Gatt101/OpenDual/releases?per_page=30";
/** GitHub answers 60 times an hour, and a screen that watches an update asks every few seconds. */
const KEEP_MS = 5 * 60_000;
const releasesSchema = z.array(z.object({
  tag_name: z.string().regex(/^v\d[A-Za-z0-9.-]*$/), prerelease: z.boolean(), draft: z.boolean(),
  assets: z.array(z.object({ name: z.string(), browser_download_url: z.string(), digest: z.string().nullish(), size: z.number() })),
}));
export type Release = z.infer<typeof releasesSchema>[number];

const compare = (left: string, right: string) => left.localeCompare(right, "en", { numeric: true });
/** Whether version `left` came after `right`. A full release comes after its own betas. */
export function isNewer(left: string, right: string): boolean {
  const [[core, beta], [otherCore, otherBeta]] = [left, right].map((version) => version.replace(/^v/, "").split(/-(.*)/s)) as [string[], string[]];
  const order = compare(core!, otherCore!);
  if (order) return order > 0;
  return otherBeta !== undefined && (beta === undefined || compare(beta, otherBeta) > 0);
}

let kept: { release: Release; at: number } | undefined;
/** The newest full release, or the newest beta while there is none. deploy/install.sh chooses the same. */
export async function newestRelease(): Promise<Release> {
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.release;
  try {
    const response = await fetch(RELEASES, { headers: { "User-Agent": "OpenDual", Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(String(response.status));
    const releases = releasesSchema.parse(await response.json()).filter(({ draft }) => !draft);
    const release = releases.find(({ prerelease }) => !prerelease) ?? releases[0]!;
    kept = { release, at: Date.now() };
    return release;
  } catch (cause) {
    throw new Error("GitHub could not be asked for the newest version. Try again in a few minutes.", { cause });
  }
}
export const forgetRelease = () => { kept = undefined; };

/** How one kind of install updates. Without `start`, the owner does it themself, as `manual` says. */
export interface Updater {
  version?: string;
  manual?: string;
  /** Whether the button works here now. */
  ready?(): boolean;
  start?(release: Release): void | Promise<void>;
  /** An update that is under way, or why the last one failed. */
  progress?(): Pick<UpdateState, "running" | "percent" | "problem">;
}

export async function updateState({ version, manual, ready, start, progress }: Updater): Promise<UpdateState> {
  const now = progress?.() ?? { running: false };
  const button = Boolean(start && (ready?.() ?? true));
  const about = { version: version ?? null, button, ...(!button && manual && { manual }), ...now };
  try {
    const latest = (await newestRelease()).tag_name.slice(1);
    return { ...about, latest, available: version === undefined || isNewer(latest, version) };
  } catch (error) {
    return { ...about, latest: null, available: false, problem: now.problem ?? (error as Error).message };
  }
}

const readable = (path: string) => { try { return { text: readFileSync(path, "utf8"), age: Date.now() - statSync(path).mtimeMs }; } catch { return undefined; } };

/**
 * A server with Docker. Nothing in OpenDual's containers may control Docker, since that would be root on the server. So
 * the button only leaves an empty file. systemd, on the server itself, sees it and runs `opendual update`, which takes
 * nothing from here. What it reports is in `folder`, where this can only read.
 */
export function serverUpdater(dataDir: string, folder: string, version?: string): Updater {
  const request = join(dataDir, "update-requested");
  const command = "sudo opendual update";
  return {
    version, manual: command,
    ready: () => readable(join(folder, "ready")) !== undefined,
    start: () => writeFileSync(request, "", { mode: 0o600 }),
    progress() {
      const asked = readable(request);
      if (asked) return asked.age < 60_000 ? { running: true } : { running: false, problem: `The update did not start. On the server, run: ${command}` };
      const status = readable(join(folder, "status"));
      const [word, ...said] = status?.text.trim().split("\n") ?? [];
      if (word === "updating" && status!.age < 60 * 60_000) return { running: true };
      if (word === "failed") return { running: false, problem: `The last update did not work. ${said.join(" ").slice(0, 600)}`.trim() };
      return { running: false };
    },
  };
}
