import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { stripVTControlCharacters } from "node:util";

export type Terminal = ReturnType<typeof openTerminal>;

export function terminalText(text: string): string {
  return stripVTControlCharacters(text).replace(/[\p{Cc}\p{Bidi_Control}]/gu, (char) =>
    char === "\n" || char === "\t" ? char : "",
  );
}

export function openTerminal() {
  const rl = createInterface({ input: stdin, output: stdout });
  const queued: string[] = [];
  let waiting: ((line: string | null) => void) | undefined;
  let interrupt: (() => void) | undefined;
  let closed = false;
  rl.on("line", (line) => {
    if (waiting) waiting(line);
    else queued.push(line);
  });
  rl.on("close", () => {
    closed = true;
    waiting?.(null);
  });
  const onInterrupt = () => {
    if (interrupt) interrupt();
    else rl.close();
  };
  rl.on("SIGINT", onInterrupt);
  process.on("SIGINT", onInterrupt);

  return {
    ask(prompt: string, options?: { signal?: AbortSignal; fresh?: boolean }): Promise<string | null> {
      const signal = options?.signal;
      stdout.write(terminalText(prompt));
      if (!options?.fresh && queued.length) return Promise.resolve(queued.shift()!);
      if (closed || signal?.aborted) return Promise.resolve(null);
      if (waiting) throw new Error("A terminal prompt is already active.");
      return new Promise((resolve) => {
        const abort = () => complete(null);
        const complete = (line: string | null) => {
          waiting = undefined;
          signal?.removeEventListener("abort", abort);
          resolve(line);
        };
        waiting = complete;
        signal?.addEventListener("abort", abort, { once: true });
      });
    },
    onInterrupt(handler?: () => void) {
      interrupt = handler;
    },
    close() {
      rl.close();
      process.off("SIGINT", onInterrupt);
    },
  };
}
