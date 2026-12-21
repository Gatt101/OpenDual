import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { settingsSchema } from "@opendual/protocol";
import { OPENCODE_BASE_URL } from "@opendual/core/providers/openai";
import type { Provider } from "@opendual/core/types";
import { defaultSettings } from "./host.ts";
import type { KeyFile } from "./key-file.ts";
import { keyOrigin } from "./owner-controls.ts";
import { setWorkspaceFolder } from "./tools-config.ts";

export function serverSettings(name: string, timeZone: string, provider: string, model: string) {
  if (provider !== "anthropic" && provider !== "openai" && provider !== "opencode" && provider !== "codex") throw new Error("Choose anthropic, openai, opencode or codex.");
  new Intl.DateTimeFormat("en", { timeZone });
  return settingsSchema.parse({
    ...defaultSettings({
      OPENDUAL_PROVIDER: provider === "anthropic" || provider === "codex" ? provider : "openai-compatible", OPENDUAL_MODEL: model,
      ...(provider === "opencode" && { OPENDUAL_BASE_URL: OPENCODE_BASE_URL }),
    }),
    setupDone: true, owner: { name, timeZone },
  });
}

/** The environment variables that give the host its key, and tie an OpenAI-compatible key to the server it belongs to. */
export function keyEnvironment(settings: ReturnType<typeof serverSettings>, key: string): Record<string, string> {
  if (settings.provider === "codex") return {}; // the ChatGPT sign-in lives in Codex's own folder, not in a key
  if (settings.provider === "anthropic") return { ANTHROPIC_API_KEY: key };
  return { OPENAI_API_KEY: key, ...(settings.baseUrl && { OPENDUAL_OPENAI_KEY_ORIGIN: settings.baseUrl }) };
}

export function readServerConfig(directory: string) {
  const fields = JSON.parse(readFileSync(join(directory, "server.json"), "utf8")) as Record<string, unknown>;
  const { name, timeZone, provider, model, workspace, key } = fields;
  if (typeof name !== "string" || typeof timeZone !== "string" || typeof provider !== "string" ||
      typeof model !== "string" || typeof workspace !== "string" || typeof key !== "string" || (!key && provider !== "codex")) {
    throw new Error("Invalid server configuration.");
  }
  const stamp = createHash("sha256").update(JSON.stringify([name, timeZone, provider, model, workspace, key])).digest("hex");
  return { settings: serverSettings(name, timeZone, provider, model), workspace, key, stamp };
}

/**
 * Puts a finished `opendual setup` to use, once: its key and project folder are saved where Settings changes them, so
 * what the owner sets later stays. Returns undefined when this setup was used before, else a function to call once the
 * host has started with its settings.
 */
export async function applySetup(dataDir: string, keys: KeyFile, setup: ReturnType<typeof readServerConfig>): Promise<(() => void) | undefined> {
  const file = join(dataDir, "setup.json");
  try {
    if ((JSON.parse(readFileSync(file, "utf8")) as { applied?: unknown } | null)?.applied === setup.stamp) return undefined;
  } catch { /* none used yet, or the note is damaged: use this setup */ }
  if (setup.key && setup.settings.provider !== "codex") await keys.save(setup.settings.provider, setup.key, keyOrigin(setup.settings.baseUrl));
  setWorkspaceFolder(dataDir, setup.workspace);
  return () => writeFileSync(file, JSON.stringify({ applied: setup.stamp }), { mode: 0o600 });
}

export async function testServerModel(provider: Provider): Promise<void> {
  try {
    await provider.turn({
      system: "Reply with OK.", messages: [{ role: "user", content: "Connection check" }],
      tools: [], maxTokens: 128, signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error("The model connection failed. Check the provider, model and key.");
  }
}
