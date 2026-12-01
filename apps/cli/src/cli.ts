// Owner chat in the terminal: the harness with two demo tools and approvals asked here.
// Run: pnpm chat   (needs ANTHROPIC_API_KEY or an `ant auth login` profile)
import { appendFileSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { z } from "zod";
import { runAgent } from "@opendual/core/loop";
import { ProviderBreaker } from "@opendual/core/guards";
import { defineTool } from "@opendual/core/tools";
import type { MessageParam } from "@opendual/core/types";
import { anthropicProvider } from "@opendual/core/providers/anthropic";
import { jsonlSink } from "./jsonl-log.ts";

const DIR = ".opendual";
mkdirSync(DIR, { recursive: true });

const tools = [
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
    run: ({ text }) => {
      appendFileSync(`${DIR}/notes.md`, `- ${new Date().toISOString()} ${text}\n`);
      return "Saved.";
    },
  }),
];

const rl = createInterface({ input: stdin, output: stdout });
const provider = anthropicProvider();
const breaker = new ProviderBreaker();
const history: MessageParam[] = [];
let running: AbortController | undefined;

// Input lines queue up, so piped input works too: rl.question drops lines that arrive while nothing is asking,
// and end of input must not end a run that is still going.
const queued: string[] = [];
let waiting: ((line: string | null) => void) | undefined;
let closed = false;
rl.on("line", (line) => {
  const resolve = waiting;
  waiting = undefined;
  if (resolve) resolve(line);
  else queued.push(line);
});
rl.on("close", () => {
  closed = true;
  waiting?.(null);
  waiting = undefined;
});
rl.on("SIGINT", () => (running ? running.abort() : rl.close()));

/** The next input line, or null at end of input or when `signal` aborts. */
function ask(prompt: string, signal?: AbortSignal): Promise<string | null> {
  stdout.write(prompt);
  if (queued.length) return Promise.resolve(queued.shift()!);
  if (closed || signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    waiting = resolve;
    signal?.addEventListener("abort", () => {
      if (waiting !== resolve) return;
      waiting = undefined;
      resolve(null);
    }, { once: true });
  });
}

console.log("OpenDual. Type a message; Ctrl+C stops a run, or exits when idle.\n");

for (;;) {
  const input = await ask("you › ");
  if (input === null) break;
  const line = input.trim();
  if (!line) continue;

  history.push({ role: "user", content: line });
  running = new AbortController();
  stdout.write("dual › ");
  const result = await runAgent({
    provider,
    breaker,
    system: "You are OpenDual, the owner's personal agent. Be brief. Use tools when they help.",
    history,
    tools,
    signal: running.signal,
    onText: (delta) => stdout.write(delta),
    onEvent: jsonlSink(`${DIR}/events.jsonl`),
    approver: async ({ tool, actionClass, input, signal }) => {
      const answer = await ask(`\n  allow ${tool} (${actionClass}) ${JSON.stringify(input)}? [y/N] `, signal);
      return answer?.trim().toLowerCase() === "y";
    },
  });
  running = undefined;
  // Nothing answered the message (refused, failed, stopped before a turn): drop it, so it is not re-sent with
  // the next message and refused again.
  if (result.added.length === 0) history.pop();
  history.push(...result.added);
  stdout.write(result.outcome === "done" ? "\n\n" : `\n  [${result.outcome}${result.error ? `: ${result.error}` : ""}]\n\n`);
}
rl.close();
