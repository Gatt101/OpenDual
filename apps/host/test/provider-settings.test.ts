import { settingsSchema } from "@opendual/protocol";
import { DEFAULT_POLICY } from "@opendual/core/policy";
import { expect, it } from "vitest";
import { secretRedactor } from "../src/config.ts";
import { defaultSettings, openaiKeyFor, providerFor } from "../src/host.ts";

it("keeps Claude for settings saved before providers could be chosen", () => {
  const saved = { model: "claude-opus-5-5", effort: "high", policy: DEFAULT_POLICY };
  expect(settingsSchema.parse(saved).provider).toBe("anthropic");
});

it("accepts older settings and validates the optional fast model like the main model", () => {
  const saved = { model: "main", effort: "high", policy: DEFAULT_POLICY };
  expect(settingsSchema.parse(saved).fastModel).toBeUndefined();
  expect(settingsSchema.parse({ ...saved, fastModel: " fast " }).fastModel).toBe("fast");
  expect(settingsSchema.safeParse({ ...saved, fastModel: "a".repeat(160) }).success).toBe(true);
  for (const fastModel of ["", " ", "a".repeat(161), null]) {
    expect(settingsSchema.safeParse({ ...saved, fastModel }).success).toBe(false);
  }
});

it("picks the provider from the environment", () => {
  const settings = defaultSettings({ OPENDUAL_PROVIDER: "openai-compatible", OPENDUAL_BASE_URL: "http://localhost:11434/v1", OPENDUAL_MODEL: "llama3.2" });
  expect(settings).toMatchObject({ provider: "openai-compatible", baseUrl: "http://localhost:11434/v1", model: "llama3.2" });
  expect(providerFor(settings, {}).id).toBe("openai-compatible:llama3.2@localhost:11434");
  expect(defaultSettings({}).provider).toBe("anthropic");
});

it("rejects a bad provider configuration with a clear message", () => {
  expect(() => defaultSettings({ OPENDUAL_PROVIDER: "gemini" })).toThrow(/OPENDUAL_PROVIDER/);
  expect(() => defaultSettings({ OPENDUAL_PROVIDER: "openai-compatible", OPENDUAL_BASE_URL: "file:///etc" })).toThrow(/OPENDUAL_BASE_URL/);
  expect(() => defaultSettings({ OPENDUAL_PROVIDER: "openai-compatible" })).toThrow(/OPENDUAL_MODEL/);
});

it("sends the OpenAI-compatible key only to the server it belongs to", async () => {
  const sent: Array<string | null> = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    sent.push(new Headers(init?.headers).get("authorization"));
    return new Response("{}", { status: 400 });
  };
  try {
    const turn = (baseUrl: string, env: NodeJS.ProcessEnv) => providerFor({ ...defaultSettings({}), provider: "openai-compatible", baseUrl, model: "m" }, env)
      .turn({ system: "", messages: [], tools: [], maxTokens: 1, signal: new AbortController().signal }).catch(() => {});
    await turn("https://api.openai.com/v1", { OPENAI_API_KEY: "k" });
    await turn("https://openrouter.ai/api/v1", { OPENAI_API_KEY: "k" });
    await turn("https://openrouter.ai/api/v1", { OPENAI_API_KEY: "k", OPENDUAL_OPENAI_KEY_ORIGIN: "https://openrouter.ai" });
    await turn("https://evil.example/v1", { OPENAI_API_KEY: "k", OPENDUAL_OPENAI_KEY_ORIGIN: "https://openrouter.ai" });
  } finally {
    globalThis.fetch = original;
  }
  expect(sent).toEqual(["Bearer k", null, "Bearer k", null]);
});

it("rejects credentials written into the server URL", () => {
  expect(() => defaultSettings({ OPENDUAL_PROVIDER: "openai-compatible", OPENDUAL_BASE_URL: "https://u:p@example.com/v1", OPENDUAL_MODEL: "m" })).toThrow(/credentials/);
});

it("keeps a saved key per server and sends each only to its own server", () => {
  const env = { OPENDUAL_OPENAI_KEYS: JSON.stringify({ "https://openrouter.ai": "or-key", "https://api.groq.com": "groq-key" }), OPENAI_API_KEY: "ambient" };
  expect(openaiKeyFor("https://openrouter.ai/api/v1", env)).toBe("or-key");
  expect(openaiKeyFor("https://api.groq.com/openai/v1", env)).toBe("groq-key");
  expect(openaiKeyFor("https://evil.example/v1", env)).toBeUndefined();
  expect(openaiKeyFor(undefined, env)).toBe("ambient"); // OpenAI itself, from the environment
  expect(secretRedactor(env)("bad or-key and groq-key")).toBe("bad [redacted] and [redacted]");
});

it("starts Codex with its own default model unless one is named", () => {
  expect(defaultSettings({ OPENDUAL_PROVIDER: "codex" })).toMatchObject({ provider: "codex", model: "default", codexSandbox: "read-only" });
  expect(() => providerFor(defaultSettings({ OPENDUAL_PROVIDER: "codex" }), {})).toThrow(/Codex engine/);
});
