import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { safeStorage } from "electron";
import { keyKinds, type KeyKind } from "@opendual/protocol";
import { z } from "zod";
import type { CredentialState } from "../shared/bridge.ts";
import { workerEnvironment, type SavedKeys } from "./worker-environment.ts";

const environmentKeys: Record<KeyKind, string[]> = {
  anthropic: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
  "openai-compatible": ["OPENAI_API_KEY"],
};

const mcpTokenSchema = z.object({ name: z.string(), url: z.string(), token: z.string().min(1) });

/**
 * One encrypted file per provider. The Anthropic file holds one key; the OpenAI-compatible file holds a key per
 * server origin, so OpenRouter, Groq and the others each keep their own and each goes only to its own server.
 */
export class Credentials {
  private readonly paths: Record<KeyKind | "composio", string>;
  constructor(paths: Record<KeyKind | "composio", string>) {
    this.paths = paths;
  }

  private stored(kind: KeyKind | "composio"): Buffer | undefined {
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

  async info(kind: KeyKind, origin?: string): Promise<CredentialState> {
    const available = await this.available();
    if (kind === "anthropic" ? this.stored(kind) : origin && available && (await this.serverKeys().catch(() => ({} as Record<string, string>)))[origin]) {
      return { source: "stored", available, ...(kind === "openai-compatible" && origin ? { origin } : {}) };
    }
    return { source: environmentKeys[kind].some((name) => process.env[name]) ? "environment" : "missing", available };
  }

  /** The Composio key for connected apps: the saved one, else COMPOSIO_API_KEY. */
  async composio(): Promise<{ state: CredentialState; key?: string; error?: string }> {
    const available = await this.available().catch(() => false);
    if (this.stored("composio")) {
      const state: CredentialState = { source: "stored", available };
      if (!available) return { state, error: "Unlock secure storage or remove the saved Composio key." };
      try {
        return { state, key: await this.decrypt("composio") };
      } catch {
        return { state, error: "The saved Composio key could not be opened. Replace it or remove it in Settings." };
      }
    }
    const key = process.env.COMPOSIO_API_KEY || undefined;
    return { state: { source: key ? "environment" : "missing", available }, key };
  }

  async saveComposio(key: string | null): Promise<void> {
    if (key === null) rmSync(this.paths.composio, { force: true });
    else await this.write("composio", key);
  }

  async sealMcpToken(name: string, url: string, token: string): Promise<string> {
    if (!await this.available()) throw new Error("Secure credential storage is unavailable.");
    const value = JSON.stringify({ name, url: new URL(url).href, token });
    return (await safeStorage.encryptStringAsync(value)).toString("base64");
  }

  async openMcpToken(name: string, url: string, encrypted: string): Promise<string | undefined> {
    try {
      if (!await this.available()) return;
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(encrypted, "base64"));
      const saved = mcpTokenSchema.parse(JSON.parse(result));
      if (saved.name === name && saved.url === new URL(url).href) return saved.token;
    } catch { /* Skip this server until its token is replaced. */ }
  }

  private async decrypt(kind: KeyKind | "composio"): Promise<string> {
    return (await safeStorage.decryptStringAsync(this.stored(kind)!)).result;
  }

  /** The OpenAI-compatible keys by origin. Reads the earlier one-key format too. */
  private async serverKeys(): Promise<Record<string, string>> {
    if (!this.stored("openai-compatible")) return {};
    const parsed = JSON.parse(await this.decrypt("openai-compatible")) as { keys?: unknown; key?: unknown; origin?: unknown };
    if (typeof parsed.key === "string" && typeof parsed.origin === "string") return { [parsed.origin]: parsed.key };
    if (!parsed.keys || typeof parsed.keys !== "object") throw new Error("malformed key file");
    return Object.fromEntries(Object.entries(parsed.keys).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  }

  async hostEnvironment(): Promise<NodeJS.ProcessEnv> {
    const saved: SavedKeys = {};
    for (const kind of keyKinds) {
      if (!this.stored(kind)) continue;
      if (!await this.available()) throw new Error("Unlock the system credential store to use the saved API key.");
      try {
        if (kind === "anthropic") saved.anthropic = await this.decrypt(kind);
        else saved[kind] = await this.serverKeys();
      } catch {
        if (kind === "anthropic") throw new Error("The saved API key could not be opened. Replace it in Settings.");
        // An unreadable OpenAI-compatible file must not stop a host that runs on Claude, and the environment's key
        // must not quietly stand in for it: no key is used until it is replaced in Settings.
        saved["openai-compatible"] = null;
        console.warn("OpenDual: the saved OpenAI-compatible API keys could not be opened. Replace them in Settings.");
      }
    }
    if (this.stored("composio")) {
      // Apps are optional: a key that cannot be opened leaves them out instead of stopping the host.
      saved.composio = await this.available() ? await this.decrypt("composio").catch(() => "") : "";
    }
    return workerEnvironment(process.env, saved);
  }

  /** Saves or removes the Anthropic key, or the key for one OpenAI-compatible server origin. */
  async save(kind: KeyKind, key: string | null, origin: string): Promise<void> {
    if (kind === "anthropic") {
      if (key === null) rmSync(this.paths.anthropic, { force: true });
      else await this.write(kind, key);
      return;
    }
    const keys = await this.serverKeys().catch(() => ({} as Record<string, string>));
    if (key === null) delete keys[origin];
    else keys[origin] = key;
    if (Object.keys(keys).length === 0) rmSync(this.paths[kind], { force: true });
    else await this.write(kind, JSON.stringify({ keys }));
  }

  private async write(kind: KeyKind | "composio", text: string): Promise<void> {
    if (!await this.available()) throw new Error("Secure credential storage is unavailable.");
    const path = this.paths[kind];
    const encrypted = await safeStorage.encryptStringAsync(text);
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
