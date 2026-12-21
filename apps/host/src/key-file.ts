import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { KeyKind } from "@opendual/protocol";
import type { CredentialState } from "@opendual/protocol/controls";
import { z } from "zod";
import type { KeyVault } from "./owner-controls.ts";
import { environmentKeys } from "./saved-keys.ts";

const savedSchema = z.object({
  anthropic: z.string().optional(), composio: z.string().optional(), "openai-compatible": z.record(z.string(), z.string()).optional(),
});
type Saved = z.infer<typeof savedSchema>;

/**
 * The owner's keys on a computer without a desktop's secure storage: keys.json in the data directory, readable only by
 * the account that runs the host. Unlike a desktop's, it is not encrypted: whatever could decrypt it would sit next to it.
 */
export class KeyFile implements KeyVault {
  private readonly path: string;
  constructor(dataDir: string) {
    this.path = join(dataDir, "keys.json");
  }

  saved(): Saved {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
      throw error;
    }
    try {
      return savedSchema.parse(JSON.parse(text));
    } catch {
      throw new Error("keys.json in the OpenDual data directory is damaged. Remove it, then save your keys again.");
    }
  }

  private state(stored: boolean, names: string[]): CredentialState {
    return { source: stored ? "stored" : names.some((name) => process.env[name]) ? "environment" : "missing", available: true };
  }

  async info(kind: KeyKind, origin: string): Promise<CredentialState> {
    const saved = this.saved();
    if (kind === "anthropic") return this.state(Boolean(saved.anthropic), environmentKeys[kind]);
    const stored = Boolean(saved[kind]?.[origin]);
    return { ...this.state(stored, environmentKeys[kind]), ...(stored && { origin }) };
  }

  async save(kind: KeyKind, key: string | null, origin: string): Promise<void> {
    const saved = this.saved();
    if (kind === "anthropic") return this.write({ ...saved, anthropic: key ?? undefined });
    const { [origin]: _old, ...others } = saved[kind] ?? {};
    const keys = key === null ? others : { ...others, [origin]: key };
    this.write({ ...saved, [kind]: Object.keys(keys).length ? keys : undefined });
  }

  async composio() {
    const { composio } = this.saved();
    return { state: this.state(Boolean(composio), ["COMPOSIO_API_KEY"]), key: composio ?? (process.env.COMPOSIO_API_KEY || undefined) };
  }

  async saveComposio(key: string | null): Promise<void> {
    this.write({ ...this.saved(), composio: key ?? undefined });
  }

  private write(keys: Saved): void {
    const temporary = `${this.path}.${randomUUID()}`;
    try {
      writeFileSync(temporary, JSON.stringify(keys), { flag: "wx", mode: 0o600 });
      renameSync(temporary, this.path);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}
