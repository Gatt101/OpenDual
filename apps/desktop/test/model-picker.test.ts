import { expect, it } from "vitest";
import { sameWords } from "../src/renderer/model-picker.tsx";

it("leaves out a model id that only repeats its name", () => {
  expect(sameWords("GPT-6.1 Terra", "gpt-6.1-terra")).toBe(true);
  expect(sameWords("Automatic", "default")).toBe(false);
  expect(sameWords("Claude Opus 5.5", "claude-opus-5-5")).toBe(true);
});
