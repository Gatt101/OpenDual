import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Settings } from "@opendual/protocol";
import type { DesktopApi } from "../src/shared/bridge.ts";
import { Setup } from "../src/renderer/setup.tsx";

const settings: Settings = {
  provider: "anthropic", model: "claude-test", effort: "high", codexSandbox: "read-only", setupDone: false,
  policy: { classes: { read: "allow", write: "ask", external: "ask", commitment: "ask" }, approvalTimeoutMs: 120_000 },
};
const api = {} as DesktopApi;
const render = (initial: Settings) => renderToStaticMarkup(<Setup api={api} initial={initial} finish={() => {}} />);

it("starts with the owner's profile and resumes at the model once it is saved", () => {
  const fresh = render(settings);
  expect(fresh).toContain("Welcome to OpenDual");
  expect(fresh).toContain("What stays on this computer");
  const resumed = render({ ...settings, owner: { name: "Ana", timeZone: "Europe/Ljubljana" } });
  expect(resumed).toContain("Choose a model");
  expect(resumed).toContain("Test connection");
});

it("keeps a custom server's address field", () => {
  const custom = render({ ...settings, owner: { name: "Ana", timeZone: "UTC" }, provider: "openai-compatible", baseUrl: "https://llm.example/v1", model: "qwen3" });
  expect(custom).toContain("Server URL");
  expect(custom).toContain("https://llm.example/v1");
});
