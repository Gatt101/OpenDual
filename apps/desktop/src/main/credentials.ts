import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { safeStorage } from "electron";
import { providerKinds, type ProviderKind } from "@opendual/protocol";
import type { CredentialState } from "../shared/bridge.ts";
import { workerEnvironment, type SavedKeys } from "./worker-environment.ts";

const environmentKeys: Record<ProviderKind, string[]> = {
  anthropic: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
  "openai-compatible": ["OPENAI_API_KEY"],
};

/** One encrypted API key file per provider. */
export class Credentials {
  private readonly paths: Record<ProviderKind, string>;
  constructor(paths: Record<ProviderKind, string>) {
    this.paths = paths;
  }

  private stored(kind: ProviderKind): Buffer | undefined {
    try {
      return readFileSync(this.paths[kind]);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
  }

  private async available(): Promise<boolean> {
    return await safeStorage.isAsyncEncryptionAvailable() &&
      (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text");
  }

  async info(kind: ProviderKind): Promise<CredentialState> {
    const available = await this.available();
    if (this.stored(kind)) {
      const origin = kind === "openai-compatible" && available ? (await this.open(kind).catch(() => undefined))?.origin : undefined;
      return { source: "stored", available, ...(origin ? { origin } : {}) };
    }
    return { source: environmentKeys[kind].some((name) => process.env[name]) ? "environment" : "missing", available };
  }

  /** The saved key; the OpenAI-compatible one is stored as JSON with its origin. */
  private async open(kind: ProviderKind): Promise<{ key: string; origin: string }> {
    const { result } = await safeStorage.decryptStringAsync(this.stored(kind)!);
    if (kind === "anthropic") return { key: result, origin: "https://api.anthropic.com" };
    const parsed = JSON.parse(result) as { key?: unknown; origin?: unknown };
    if (typeof parsed.key !== "string" || typeof parsed.origin !== "string") throw new Error("malformed key file");
    return { key: parsed.key, origin: parsed.origin };
  }

  async hostEnvironment(): Promise<NodeJS.ProcessEnv> {
    const saved: SavedKeys = {};
    for (const kind of providerKinds) {
      if (!this.stored(kind)) continue;
      if (!await this.available()) throw new Error("Unlock the system credential store to use the saved API key.");
      try {
        const opened = await this.open(kind);
        if (kind === "anthropic") saved.anthropic = opened.key;
        else saved[kind] = opened;
      } catch {
        if (kind === "anthropic") throw new Error("The saved API key could not be opened. Replace it in Settings.");
        // An unreadable OpenAI-compatible key must not stop a host that runs on Claude, and the environment's key
        // must not quietly stand in for it: no key is used until it is replaced in Settings.
        saved["openai-compatible"] = null;
        console.warn(`OpenDual: the saved ${kind} API key could not be opened. Replace it in Settings.`);
      }
    }
    return workerEnvironment(process.env, saved);
  }

  async save(kind: ProviderKind, key: string | null, origin: string): Promise<void> {
    const path = this.paths[kind];
    if (key === null) {
      rmSync(path, { force: true });
      return;
    }
    if (!await this.available()) throw new Error("Secure credential storage is unavailable.");
    const encrypted = await safeStorage.encryptStringAsync(kind === "anthropic" ? key : JSON.stringify({ key, origin }));
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${randomUUID()}`;
    try {
      writeFileSync(temporary, encrypted, { flag: "wx", mode: 0o600 });
      renameSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}
