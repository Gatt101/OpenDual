import { describe, expect, it } from "vitest";
import { z } from "zod";
import { decide, DEFAULT_POLICY } from "../src/policy.ts";
import { defineTool, toolSpec } from "../src/tools.ts";

describe("tool hooks for outside tools", () => {
  it("sends a tool's own JSON schema to the model when it has one", () => {
    const schema = { type: "object" as const, properties: { q: { type: "string", pattern: "^a" } }, required: ["q"] };
    const tool = defineTool({ name: "t", description: "d", actionClass: "read", input: z.object({ q: z.string() }), inputSchema: schema, run: () => "" });
    expect(toolSpec(tool)).toEqual({ name: "t", description: "d", input_schema: schema });
  });

  it("turns an allow into an ask for an always-ask tool, but never overrides a deny", () => {
    const policy = { ...DEFAULT_POLICY, tools: { blocked: "deny" as const } };
    expect(decide(policy, "shell", "read", true)).toBe("ask");
    expect(decide(policy, "shell", "read")).toBe("allow");
    expect(decide(policy, "blocked", "read", true)).toBe("deny");
  });
});
