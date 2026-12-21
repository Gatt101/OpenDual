import type { KeyKind } from "@opendual/protocol";

/** The environment variables that hold a key when none is saved. */
export const environmentKeys: Record<KeyKind, string[]> = {
  anthropic: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
  "openai-compatible": ["OPENAI_API_KEY"],
};

const blockedLaunch = new Set(["NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"]);
const blockedWithSavedKey: Record<keyof SavedKeys, string[]> = {
  composio: ["COMPOSIO_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS"],
  "openai-compatible": ["OPENAI_API_KEY", "OPENDUAL_OPENAI_KEY_ORIGIN", "OPENDUAL_OPENAI_KEYS"],
};

/** The saved Anthropic key, and the OpenAI-compatible keys by the server origin each may be sent to. */
export interface SavedKeys {
  anthropic?: string;
  /** null: a key file exists but could not be opened, so no environment key may stand in for it. */
  "openai-compatible"?: Record<string, string> | null;
  /** The Composio key for connected apps. */
  composio?: string;
}

/** The host's environment. A saved key replaces whatever the environment had for that provider. */
export function workerEnvironment(source: NodeJS.ProcessEnv, saved: SavedKeys = {}): NodeJS.ProcessEnv {
  const blocked = new Set(blockedLaunch);
  for (const kind of Object.keys(saved) as (keyof SavedKeys)[]) {
    for (const name of [...blockedWithSavedKey[kind], "NODE_TLS_REJECT_UNAUTHORIZED"]) blocked.add(name);
  }
  const environment = Object.fromEntries(Object.entries(source).filter(([key]) => !blocked.has(key.toUpperCase())));
  if (saved.anthropic !== undefined) {
    environment.ANTHROPIC_API_KEY = saved.anthropic;
    environment.ANTHROPIC_BASE_URL = "https://api.anthropic.com";
  }
  if (saved.composio !== undefined) environment.COMPOSIO_API_KEY = saved.composio;
  // The host sends each key only to the origin it was saved for (see openaiKeyFor).
  const openai = saved["openai-compatible"];
  if (openai && Object.keys(openai).length) environment.OPENDUAL_OPENAI_KEYS = JSON.stringify(openai);
  return environment;
}

export { secretRedactor as credentialRedactor } from "./config.ts";
