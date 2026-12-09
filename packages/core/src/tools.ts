import { z } from "zod";
import type { ActionClass, ToolSpec } from "./types.ts";

export interface ToolContext {
  signal: AbortSignal;
  runId?: string;
}

export interface Tool<I = unknown> {
  name: string;
  description: string;
  actionClass: ActionClass;
  input: z.ZodType<I>;
  /** The schema sent to the model, when it comes from elsewhere (an MCP server). `input` still validates every call. */
  inputSchema?: ToolSpec["input_schema"];
  /**
   * The class of one call, when it depends on the input: a tool that runs other tools (an app router, say) is a read
   * for some calls and sends something for others. `actionClass` is used when this is absent or fails.
   */
  classify?(input: I, context: ToolContext): ActionClass | Promise<ActionClass>;
  /** Ask the owner before every call, whatever the policy says for the class. A `deny` still wins. */
  alwaysAsk?: boolean;
  run(input: I, context: ToolContext): Promise<string> | string;
}

/** Keeps the input type tied to the schema. */
export function defineTool<S extends z.ZodType>(tool: Omit<Tool<z.infer<S>>, "input"> & { input: S }): Tool {
  return tool as unknown as Tool;
}

/** The API's tool definition, generated from the zod schema. */
export function toolSpec(tool: Tool): ToolSpec {
  const { $schema: _ignored, ...schema } = (tool.inputSchema ?? z.toJSONSchema(tool.input)) as Record<string, unknown>;
  return { name: tool.name, description: tool.description, input_schema: schema as ToolSpec["input_schema"] };
}
