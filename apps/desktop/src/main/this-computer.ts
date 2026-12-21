// Apps, MCP servers, keys, the project folder and phone access are files and processes of this computer. While the
// desktop shows a server, the window must neither see them as the server's nor change them.
import { channels } from "../shared/bridge.ts";

/** What a read answers while a server is in use: nothing of this computer's. */
const empty: Record<string, unknown> = {
  [channels.apps]: { key: { source: "missing", available: false }, connections: [] },
  [channels.searchApps]: [],
  [channels.appTools]: [],
  [channels.mcpServers]: [],
  [channels.credential]: { source: "missing", available: false },
  [channels.phone]: { enabled: false, running: false, urls: [], devices: [], error: null },
};
/** Changes to this computer, refused while a server is in use. */
const refused = new Set<string>([
  channels.saveAppsKey, channels.connectApp, channels.disconnectApp, channels.setAppToolClass, channels.addMcpServer,
  channels.removeMcpServer, channels.saveKey, channels.chooseFolder, channels.setPhone, channels.pairPhone,
  channels.revokePhone, channels.cancelPairing,
]);

export function thisComputerOnly(
  channel: string, handle: (...args: unknown[]) => unknown, server: () => string | undefined,
): (...args: unknown[]) => unknown {
  if (!Object.hasOwn(empty, channel) && !refused.has(channel)) return handle;
  return (...args) => {
    const name = server();
    if (name === undefined) return handle(...args);
    if (refused.has(channel)) throw new Error(`That belongs to this computer. Switch from ${name} to this computer first.`);
    return empty[channel];
  };
}
