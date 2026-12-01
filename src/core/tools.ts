import { z } from "zod";
import type { ActionClass, ToolSpec } from "./types.ts";

export interface ToolContext {
  signal: AbortSignal;
}

export interface Tool<I = unknown> {
  name: string;
  description: string;
  actionClass: ActionClass;
  input: z.ZodType<I>;
  run(input: I, context: ToolContext): Promise<string> | string;
}

/** Keeps the input type tied to the schema. */
export function defineTool<S extends z.ZodType>(tool: Omit<Tool<z.infer<S>>, "input"> & { input: S }): Tool {
  return tool as unknown as Tool;
}

/** The API's tool definition, generated from the zod schema. */
export function toolSpec(tool: Tool): ToolSpec {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(tool.input) as Record<string, unknown>;
  return { name: tool.name, description: tool.description, input_schema: schema as ToolSpec["input_schema"] };
}
