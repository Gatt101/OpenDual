// Proof of work: a picture after each thing a bot did in its browser, kept with the task, so the owner can look back at it.
import { appendFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { replaySchema, type Replay } from "@opendual/protocol";
import type { Page } from "playwright-core";

/** Pictures kept of one task, and tasks kept for one bot. A picture is about 100 KB. */
const MAX_SHOTS = 100;
const MAX_RUNS = 20;

/** The page as a picture, or undefined when it does not answer. */
export const pictureOf = (page: Page): Promise<Buffer | undefined> => page.screenshot({ type: "jpeg", quality: 55, timeout: 3_000 }).catch(() => undefined);

export class Replays {
  private readonly root: string;
  constructor(root: string) { this.root = root; }

  /** Run and bot ids come from the host's own database, so neither can lead out of the folder. */
  private folder(bot: string, runId: string): string { return join(this.root, bot, "replay", runId); }

  async list(bot: string, runId: string): Promise<Replay> {
    const lines = await readFile(join(this.folder(bot, runId), "steps.jsonl"), "utf8").catch(() => "");
    return replaySchema.parse(lines.split("\n").flatMap((line) => {
      try { return line ? [JSON.parse(line) as unknown] : []; } catch { return []; } // the host stopped halfway through a line
    }));
  }

  /** Adds one step. Without a picture, the step says why there is none. */
  async add(bot: string, runId: string, step: { did: string; site: string; missing?: "private" | "failed" }, jpeg: Buffer | undefined, now: number): Promise<void> {
    const folder = this.folder(bot, runId);
    const before = await this.list(bot, runId);
    if (before.length >= MAX_SHOTS) return;
    if (!before.length) await this.tidy(bot);
    await mkdir(folder, { recursive: true });
    const picture = `${before.length}.jpg`;
    if (jpeg) await writeFile(join(folder, picture), jpeg, { mode: 0o600 });
    await appendFile(join(folder, "steps.jsonl"), `${JSON.stringify({ at: now, ...step, ...(jpeg && { picture }) })}\n`, { mode: 0o600 });
  }

  async picture(bot: string, runId: string, index: number): Promise<string | undefined> {
    const name = (await this.list(bot, runId))[index]?.picture;
    return name && (await readFile(join(this.folder(bot, runId), name)).catch(() => undefined))?.toString("base64");
  }

  /** Makes room for one more task: the oldest go. */
  private async tidy(bot: string): Promise<void> {
    const root = join(this.root, bot, "replay");
    const runs = await Promise.all((await readdir(root).catch(() => [])).map(async (name) => ({ name, at: (await stat(join(root, name))).mtimeMs })));
    for (const { name } of runs.sort((left, right) => right.at - left.at).slice(MAX_RUNS - 1)) await rm(join(root, name), { recursive: true, force: true });
  }

  async remove(bot: string, runId: string): Promise<void> {
    await rm(this.folder(bot, runId), { recursive: true, force: true, maxRetries: 3 });
  }

  async clear(bot: string): Promise<void> {
    await rm(join(this.root, bot, "replay"), { recursive: true, force: true, maxRetries: 3 });
  }
}
