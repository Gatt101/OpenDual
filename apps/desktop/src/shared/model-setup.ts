import type { CodexStatus, ModelOption, ProviderKind, Settings } from "@opendual/protocol";

export interface Preset { id: string; name: string; provider: ProviderKind; baseUrl?: string; hint?: string; keys?: string }
/** Every OpenAI-compatible preset is the same provider at a different address, each with its own saved key. */
export const presets: Preset[] = [
  { id: "anthropic", name: "Anthropic (Claude)", provider: "anthropic", keys: "https://console.anthropic.com/settings/keys" },
  { id: "codex", name: "Codex (your ChatGPT plan)", provider: "codex" },
  { id: "openai", name: "OpenAI", provider: "openai-compatible", baseUrl: "https://api.openai.com/v1", keys: "https://platform.openai.com/api-keys" },
  { id: "openrouter", name: "OpenRouter", provider: "openai-compatible", baseUrl: "https://openrouter.ai/api/v1", keys: "https://openrouter.ai/keys" },
  { id: "gemini", name: "Google Gemini", provider: "openai-compatible", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keys: "https://aistudio.google.com/apikey" },
  { id: "groq", name: "Groq", provider: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1" },
  { id: "deepseek", name: "DeepSeek", provider: "openai-compatible", baseUrl: "https://api.deepseek.com/v1" },
  { id: "mistral", name: "Mistral", provider: "openai-compatible", baseUrl: "https://api.mistral.ai/v1" },
  { id: "xai", name: "xAI (Grok)", provider: "openai-compatible", baseUrl: "https://api.x.ai/v1" },
  { id: "together", name: "Together AI", provider: "openai-compatible", baseUrl: "https://api.together.xyz/v1" },
  { id: "fireworks", name: "Fireworks", provider: "openai-compatible", baseUrl: "https://api.fireworks.ai/inference/v1" },
  { id: "cerebras", name: "Cerebras", provider: "openai-compatible", baseUrl: "https://api.cerebras.ai/v1" },
  { id: "ollama", name: "Ollama (on this computer)", provider: "openai-compatible", baseUrl: "http://localhost:11434/v1", hint: "Runs locally. No key needed." },
  { id: "lmstudio", name: "LM Studio (on this computer)", provider: "openai-compatible", baseUrl: "http://localhost:1234/v1", hint: "Runs locally. No key needed." },
  { id: "custom", name: "Other OpenAI-compatible server", provider: "openai-compatible" },
];
const trim = (url: string | undefined) => url?.replace(/\/+$/, "");
/** The preset that matches saved settings; an unknown address is a custom server. */
export function presetOf(settings: Pick<Settings, "provider" | "baseUrl">): Preset {
  if (settings.provider !== "openai-compatible") return presets.find((preset) => preset.provider === settings.provider)!;
  const url = trim(settings.baseUrl) ?? "https://api.openai.com/v1";
  return presets.find((preset) => preset.baseUrl && trim(preset.baseUrl) === url) ?? presets.at(-1)!;
}

/** An http(s) address a key can be saved for. */
export function webAddress(url: string | undefined): boolean {
  try {
    return /^https?:$/.test(new URL(url ?? "").protocol);
  } catch {
    return false;
  }
}

/** A server on this computer, which needs no key. */
export function isLocal(baseUrl: string | undefined): boolean {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseUrl ?? "").hostname);
  } catch {
    return false;
  }
}

/** An error's message without Electron's "Error invoking remote method" prefix. */
export const errorText = (error: unknown, fallback: string) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") : fallback;

/** Every time zone this runtime knows, with the saved one first if the list lacks it. */
export const zones = (current: string) => {
  const known = Intl.supportedValuesOf("timeZone");
  return known.includes(current) ? known : [current, ...known];
};

export interface Check { ok: boolean; text: string; next?: string }

/** The result of listing the provider's models with the saved key: whether the model can be used, and what to do if not. */
export function checkConnection(settings: Pick<Settings, "provider" | "baseUrl" | "model">, outcome: { models: ModelOption[] } | { error: string }): Check {
  const preset = presetOf(settings);
  if ("models" in outcome) {
    const listed = !outcome.models.length || outcome.models.some((model) => model.id === settings.model)
      || (settings.provider === "codex" && settings.model === "default");
    return listed ? { ok: true, text: `Connected to ${preset.name}.` }
      : { ok: false, text: `Connected, but ${preset.name} does not offer ${settings.model}.`, next: "Choose a model from the list." };
  }
  const error = outcome.error.replace(/^Could not list models: /, "");
  const text = `Could not connect: ${error}`;
  if (settings.provider === "codex") return { ok: false, text, next: "Open Codex, sign in with ChatGPT, then check again." };
  if (/\b(401|403)\b|api key|authenticat|unauthori[sz]ed|permission/i.test(error)) {
    return { ok: false, text, next: `The key was not accepted. Paste it again${preset.keys ? `, or create a new one at ${preset.keys}` : ""}.` };
  }
  if (isLocal(settings.baseUrl) && /fetch failed|ECONNREFUSED|connect/i.test(error)) {
    return { ok: false, text, next: `Nothing answered at ${settings.baseUrl}. Start ${preset.id === "lmstudio" ? "LM Studio's local server" : preset.id === "ollama" ? "Ollama" : "the server"}, then test again.` };
  }
  if (/\b404\b/.test(error)) return { ok: false, text, next: "Check the server URL. It usually ends in /v1." };
  if (/timeout|timed out|aborted|fetch failed|ENOTFOUND|network/i.test(error)) {
    return { ok: false, text, next: "The server could not be reached. Check your internet connection and the server URL, then test again." };
  }
  if (/\b429\b|quota|billing|credit/i.test(error)) return { ok: false, text, next: "The provider refused for billing or rate limits. Check your account with them." };
  return { ok: false, text, next: "Check the provider, key and model, then test again." };
}

/** What Codex needs before it can run, or undefined when it is ready. */
export function codexNextStep(status: CodexStatus): string | undefined {
  if (!status.found) return "Install the Codex app, or the codex CLI, and sign in with ChatGPT. Then check again.";
  if (!status.signedIn) return "Codex is installed but not signed in. Open Codex (or run codex login) and sign in with ChatGPT. Then check again.";
  return undefined;
}
