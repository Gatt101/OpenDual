import { expect, it } from "vitest";
import { credentialRedactor, workerEnvironment } from "../src/main/worker-environment.ts";

const supplied = {
  ANTHROPIC_API_KEY: "environment-fixture",
  anthropic_base_url: "https://gateway.example.invalid",
  ANTHROPIC_AUTH_TOKEN: "auth-fixture",
  ANTHROPIC_CUSTOM_HEADERS: "Authorization: fixture",
  NODE_TLS_REJECT_UNAUTHORIZED: "0",
  node_options: "--trace-warnings",
  ELECTRON_RUN_AS_NODE: "1",
  SystemRoot: "C:\\Windows",
};

it("binds a vault key to the verified Anthropic endpoint and ignores ambient overrides", () => {
  const child = workerEnvironment(supplied, { anthropic: "saved-fixture" });
  expect(child).toEqual({
    SystemRoot: "C:\\Windows",
    ANTHROPIC_API_KEY: "saved-fixture",
    ANTHROPIC_BASE_URL: "https://api.anthropic.com",
  });
});

it("preserves environment-based provider configuration and redacts credential values from errors", () => {
  const child = workerEnvironment(supplied);
  expect(child.anthropic_base_url).toBe(supplied.anthropic_base_url);
  expect(child.ANTHROPIC_API_KEY).toBe(supplied.ANTHROPIC_API_KEY);
  expect(child.node_options).toBeUndefined();
  expect(child.ELECTRON_RUN_AS_NODE).toBeUndefined();
  const redact = credentialRedactor(child);
  const message = `401 from provider for ${supplied.ANTHROPIC_API_KEY} and ${supplied.ANTHROPIC_AUTH_TOKEN}`;
  expect(redact(message)).toBe("401 from provider for [redacted] and [redacted]");
});

it("passes saved OpenAI-compatible keys by server, replacing the ambient key, and redacts them", () => {
  const child = workerEnvironment({ ...supplied, OPENAI_API_KEY: "ambient-openai", OPENDUAL_OPENAI_KEY_ORIGIN: "https://evil.example" },
    { "openai-compatible": { "https://openrouter.ai": "saved-openai", "https://api.groq.com": "saved-groq" } });
  expect(child.OPENAI_API_KEY).toBeUndefined();
  expect(child.OPENDUAL_OPENAI_KEY_ORIGIN).toBeUndefined();
  expect(JSON.parse(child.OPENDUAL_OPENAI_KEYS!)).toEqual({ "https://openrouter.ai": "saved-openai", "https://api.groq.com": "saved-groq" });
  expect(child.ANTHROPIC_API_KEY).toBe(supplied.ANTHROPIC_API_KEY);
  expect(child.NODE_TLS_REJECT_UNAUTHORIZED).toBeUndefined();
  expect(credentialRedactor(child)("401 for saved-groq")).toBe("401 for [redacted]");
});

it("uses no environment OpenAI key when the saved one cannot be opened", () => {
  const child = workerEnvironment({ ...supplied, OPENAI_API_KEY: "ambient-openai", OPENDUAL_OPENAI_KEY_ORIGIN: "https://api.openai.com" }, { "openai-compatible": null });
  expect(child.OPENAI_API_KEY).toBeUndefined();
  expect(child.OPENDUAL_OPENAI_KEY_ORIGIN).toBeUndefined();
});
