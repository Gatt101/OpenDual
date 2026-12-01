import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { safeStorage } from "electron";
import type { CredentialState } from "../shared/bridge.ts";
import { workerEnvironment } from "./worker-environment.ts";

export class Credentials {
  private readonly path: string;
  constructor(path: string) {
    this.path = path;
  }

  private stored(): Buffer | undefined {
    try {
      return readFileSync(this.path);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
  }

  private async available(): Promise<boolean> {
    return await safeStorage.isAsyncEncryptionAvailable() &&
      (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text");
  }

  async info(): Promise<CredentialState> {
    const source = this.stored() ? "stored" :
      process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN ? "environment" : "missing";
    return { source, available: await this.available() };
  }

  async hostEnvironment(): Promise<NodeJS.ProcessEnv> {
    const encrypted = this.stored();
    if (encrypted) {
      if (!await this.available()) throw new Error("Unlock the system credential store to use the saved API key.");
      try {
        const { result } = await safeStorage.decryptStringAsync(encrypted);
        return workerEnvironment(process.env, result);
      } catch {
        throw new Error("The saved API key could not be opened. Replace it in Settings.");
      }
    }
    return workerEnvironment(process.env);
  }

  async save(key: string | null): Promise<void> {
    if (key === null) {
      rmSync(this.path, { force: true });
      return;
    }
    if (!await this.available()) throw new Error("Secure credential storage is unavailable.");
    const encrypted = await safeStorage.encryptStringAsync(key);
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${randomUUID()}`;
    try {
      writeFileSync(temporary, encrypted, { flag: "wx", mode: 0o600 });
      renameSync(temporary, this.path);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}
