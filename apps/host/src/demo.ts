import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { defineTool } from "@opendual/core/tools";
import { z } from "zod";

export const REPLY_STYLE = "Reply directly in the first person. Skip the self-introduction unless asked.";
export const DEMO_SYSTEM = `You are the owner's personal assistant. ${REPLY_STYLE} Be brief. Use tools when they help.`;

export function demoTools(dataDir: string) {
  return [
    defineTool({
      name: "current_time",
      description: "The current date and time, with the owner's time zone.",
      actionClass: "read",
      input: z.object({}),
      run: () => `${new Date().toString()} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`,
    }),
    defineTool({
      name: "write_note",
      description: "Append a note to the owner's notes file.",
      actionClass: "write",
      input: z.object({ text: z.string().min(1).describe("The note to save") }),
      run: ({ text }, { signal }) => {
        signal.throwIfAborted();
        appendFileSync(join(dataDir, "notes.md"), `- ${new Date().toISOString()} ${text}\n`, { mode: 0o600 });
        return "Saved.";
      },
    }),
  ];
}
