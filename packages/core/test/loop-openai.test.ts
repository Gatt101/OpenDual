// The loop's whole test suite again, with every scripted turn served through the OpenAI-compatible provider.
import { vi } from "vitest";

vi.mock("../src/providers/scripted.ts", async (original) => {
  const scripted = await original<typeof import("../src/providers/scripted.ts")>();
  const { throughOpenAI } = await import("./openai-fake.ts");
  return { ...scripted, scriptedProvider: (script: Parameters<typeof scripted.scriptedProvider>[0]) => throughOpenAI(scripted.scriptedProvider(script)) };
});

process.env.OPENDUAL_LOOP_VIA = "openai";
await import("./loop.test.ts");
