// The server's place for commands: compose.yaml runs this in a container without OpenDual's data (see @opendual/tools/commands).
import { serveCommands } from "@opendual/tools/commands";

const socket = process.env.OPENDUAL_COMMANDS_SOCKET;
if (!socket) throw new Error("Set OPENDUAL_COMMANDS_SOCKET.");
const server = serveCommands(socket);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
    server.closeAllConnections(); // ends the commands still running
  });
}
