import { join } from "node:path";
import { stdout } from "node:process";
import { ProviderBreaker } from "@opendual/core/guards";
import { runAgent } from "@opendual/core/loop";
import type { MessageParam } from "@opendual/core/types";
import { defaultSettings, providerFor } from "@opendual/host";
import { localConfig, secretRedactor } from "@opendual/host/config";
import { DEMO_SYSTEM, demoTools } from "@opendual/host/demo";
import { prepareDataDirectory } from "@opendual/host/private-data";
import { jsonlSink } from "./jsonl-log.ts";
import { terminalText, type Terminal } from "./terminal.ts";

export async function directChat(terminal: Terminal): Promise<void> {
  const { dataDir } = localConfig();
  prepareDataDirectory(dataDir);
  const tools = demoTools(dataDir);
  const provider = providerFor(defaultSettings());
  const breaker = new ProviderBreaker();
  const history: MessageParam[] = [];

  for (;;) {
    const text = (await terminal.ask("you › "))?.trim();
    if (text === undefined) return;
    if (!text) continue;
    history.push({ role: "user", content: text });
    const controller = new AbortController();
    terminal.onInterrupt(() => controller.abort());
    stdout.write("dual › ");
    const result = await runAgent({
      provider, breaker, system: DEMO_SYSTEM, history, tools, signal: controller.signal, redactProviderError: secretRedactor(process.env),
      onText: (delta) => stdout.write(terminalText(delta)),
      onEvent: jsonlSink(join(dataDir, "events.jsonl")),
      approver: async ({ tool, actionClass, input, signal }) => {
        const answer = await terminal.ask(`\n  allow ${tool} (${actionClass}) ${JSON.stringify(input)}? [y/N] `, { signal, fresh: true });
        return answer?.trim().toLowerCase() === "y";
      },
    });
    terminal.onInterrupt();
    if (!result.added.length) history.pop();
    history.push(...result.added);
    stdout.write(result.outcome === "done" ? "\n\n" : terminalText(`\n  [${result.outcome}${result.error ? `: ${result.error}` : ""}]\n\n`));
  }
}
