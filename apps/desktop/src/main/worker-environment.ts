import type { ProviderKind } from "@opendual/protocol";

const blockedLaunch = new Set(["NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"]);
const blockedWithSavedKey: Record<ProviderKind, string[]> = {
  anthropic: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS"],
  "openai-compatible": ["OPENAI_API_KEY", "OPENDUAL_OPENAI_KEY_ORIGIN"],
};

/** A saved key and, for OpenAI-compatible servers, the one origin it may be sent to. */
export interface SavedKeys {
  anthropic?: string;
  /** null: a key file exists but could not be opened, so no environment key may stand in for it. */
  "openai-compatible"?: { key: string; origin: string } | null;
}

/** The host's environment. A saved key replaces whatever the environment had for that provider. */
export function workerEnvironment(source: NodeJS.ProcessEnv, saved: SavedKeys = {}): NodeJS.ProcessEnv {
  const blocked = new Set(blockedLaunch);
  for (const kind of Object.keys(saved) as ProviderKind[]) {
    for (const name of [...blockedWithSavedKey[kind], "NODE_TLS_REJECT_UNAUTHORIZED"]) blocked.add(name);
  }
  const environment = Object.fromEntries(Object.entries(source).filter(([key]) => !blocked.has(key.toUpperCase())));
  if (saved.anthropic !== undefined) {
    environment.ANTHROPIC_API_KEY = saved.anthropic;
    environment.ANTHROPIC_BASE_URL = "https://api.anthropic.com";
  }
  // The host sends this key only to the origin it was saved for (see providerFor).
  const openai = saved["openai-compatible"];
  if (openai) {
    environment.OPENAI_API_KEY = openai.key;
    environment.OPENDUAL_OPENAI_KEY_ORIGIN = openai.origin;
  }
  return environment;
}

export { secretRedactor as credentialRedactor } from "@opendual/host/config";
