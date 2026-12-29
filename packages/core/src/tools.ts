import { z } from "zod";
import type { ActionClass, ToolSpec } from "./types.ts";

/** A picture for the model to look at, as base64. */
export interface Picture {
  mediaType: "image/jpeg" | "image/png" | "image/webp";
  data: string;
}

export interface ToolContext {
  signal: AbortSignal;
  runId?: string;
  /** Adds a picture to this call's result, beside its text. Missing where no model reads the result. */
  show?: (picture: Picture) => void;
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
  /**
   * Ask the owner before every call, whatever the policy says for the class. A `deny` still wins. With "owner", only
   * the owner can answer: neither `autoApprove` nor a standing permission skips the question.
   */
  alwaysAsk?: boolean | "owner";
  /** The same call is often made again on purpose, such as a test command after each fix. */
  repeatable?: boolean;
  /** The same call moves on each time, such as a "Next" button, so it may go on for as long as each answer is one not seen before. */
  advances?: boolean;
  /** Only looks something up, though its class is not read. Such calls run side by side; anything else beyond a read runs alone, in order. */
  looksUp?: boolean;
  /** How long one call may take, when the usual limit is too short for it. */
  timeoutMs?: number;
  run(input: I, context: ToolContext): Promise<string> | string;
}

/**
 * The service itself said the call failed, or it was never sent, so the same call may be tried again. After any other
 * error a call that reaches other people may have gone through, and the loop does not repeat it.
 */
export class ToolFailed extends Error {}

/** Keeps the input type tied to the schema. */
export function defineTool<S extends z.ZodType>(tool: Omit<Tool<z.infer<S>>, "input"> & { input: S }): Tool {
  return tool as unknown as Tool;
}

/** The API's tool definition, generated from the zod schema. */
export function toolSpec(tool: Tool): ToolSpec {
  const { $schema: _ignored, ...schema } = (tool.inputSchema ?? z.toJSONSchema(tool.input)) as Record<string, unknown>;
  return { name: tool.name, description: tool.description, input_schema: schema as ToolSpec["input_schema"] };
}
