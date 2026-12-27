import { expect, it } from "vitest";
import type { Settings } from "@opendual/protocol";
import { toSave } from "../src/renderer/settings.tsx";

it("saves only the owner from About you, not a provider that was being looked at", () => {
  const saved: Settings = { provider: "anthropic", model: "claude-opus-5-6", effort: "high", policy: { classes: { read: "allow", write: "ask", external: "ask", commitment: "ask" }, approvalTimeoutMs: 60_000 } };
  const edited: Settings = { ...saved, provider: "codex", model: "default", owner: { name: "Ana", timeZone: "Europe/London" } };
  expect(toSave("you", edited, saved)).toEqual({ ...saved, owner: edited.owner });
  expect(toSave("model", edited, saved)).toBe(edited);
});
