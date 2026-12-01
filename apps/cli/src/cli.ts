import { directChat } from "./direct.ts";
import { hostChat } from "./host-chat.ts";
import { openTerminal, terminalText } from "./terminal.ts";

const terminal = openTerminal();
try {
  console.log("OpenDual. Type a message. Ctrl+C stops a run or exits when idle.\n");
  if (process.argv.includes("--direct", 2)) await directChat(terminal);
  else await hostChat(terminal);
} catch (error) {
  console.error(error instanceof Error ? terminalText(error.message) : "OpenDual could not finish the chat.");
  process.exitCode = 1;
} finally {
  terminal.close();
}
