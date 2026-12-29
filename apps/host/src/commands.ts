// The server's place for commands: compose.yaml runs this in a container without OpenDual's data (see @opendual/tools/commands).
import { spawn } from "node:child_process";
import { offlineLine, serveCommands } from "@opendual/tools/commands";

/** In the image, a folder of OpenDual's account that nothing else uses. */
const OFFLINE = "/run/opendual-offline/run.sock";

if (process.argv[2] === "offline") {
  process.title = "opendual-offline"; // a bot that ends every "node" to stop its own site must not end this one
  serveCommands(OFFLINE);
} else {
  const socket = process.env.OPENDUAL_COMMANDS_SOCKET;
  if (!socket) throw new Error("Set OPENDUAL_COMMANDS_SOCKET.");
  const [file, args] = offlineLine(process.execPath, ...process.execArgv, process.argv[1]!, "offline");
  // ponytail: it runs as the bots' account, so a bot can end it, along with its jobs. It is back a second later.
  const offline = () => void spawn(file, args, { stdio: ["ignore", "inherit", "inherit"] }).on("error", console.error).once("close", () => setTimeout(offline, 1_000));
  offline();
  serveCommands(socket, { offline: OFFLINE });
  // The container ends with this, and every command in it.
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit());
}
