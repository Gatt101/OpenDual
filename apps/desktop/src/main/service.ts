import { realpathSync } from "node:fs";
import { inboxSchema } from "@opendual/protocol";
import type { Presence } from "@opendual/protocol/presence";
import { ownerService } from "@opendual/host-client/owner-service";
import { ownerControls, type PhoneControl } from "@opendual/host/owner-controls";
import type { Updater } from "@opendual/host/updates";
import { isInside } from "@opendual/host/tools-config";
import { z } from "zod";
import type { Credentials } from "./credentials.ts";
import { RemoteHost, remoteInputSchema } from "./remote.ts";
import type { Supervisor } from "./supervisor.ts";

/** The desktop app is an owner presence: it shows replies and answers approvals. */
export const desktopPresence: Presence = { kind: "desktop", name: "Desktop", can: ["text", "owner"] };

export function hostService(supervisor: Supervisor, credentials: Credentials, openExternal: (url: string) => Promise<void>, phone?: PhoneControl, updater?: Updater) {
  /** This computer's keys, apps, MCP servers, folder and phones. They work without its host, so a broken key can be replaced. */
  const own = ownerControls({
    dataDir: supervisor.dataDirectory, vault: credentials, phone, updater,
    busy: async () => (await (await supervisor.local()).request("/v1/inbox", inboxSchema)).active.length > 0,
    restart: () => supervisor.restartLocal(),
  });
  return {
    /** For this computer's own browsers to use as well, so that changes still happen one at a time. */
    own,
    ...ownerService({
      client: () => supervisor.client(), presence: desktopPresence, openExternal,
      // A server runs them in its own host.
      controls: () => supervisor.remote?.name ?? own,
      restarted: (before) => supervisor.restarted(before),
      // Resolved as the host resolves its folder: native would spell a short name or a mapped drive another way.
      isOwnFolder: (path) => !supervisor.remote && isInside(realpathSync(supervisor.dataDirectory), path),
    }),
    remote: () => supervisor.servers,
    async connectRemote(input: unknown) {
      const { trust, ...server } = remoteInputSchema.parse(input);
      const unknown = await RemoteHost.unknownKey(server);
      if (unknown) {
        if (unknown.fingerprint !== trust) return { ...supervisor.servers, unknownKey: unknown.fingerprint };
        RemoteHost.trust(unknown);
      }
      const token = server.token ?? await RemoteHost.fetchToken(server);
      await supervisor.useRemote((remote) => remote.add({ ...server, token }));
      return supervisor.servers;
    },
    /** A saved server by id, or null for this computer. */
    async switchComputer(id: unknown) {
      const next = z.string().min(1).max(100).nullable().parse(id);
      await supervisor.useRemote((remote) => remote.use(next));
      return supervisor.servers;
    },
    async removeRemote(id: unknown) {
      const gone = z.string().min(1).max(100).parse(id);
      await supervisor.useRemote((remote) => remote.remove(gone));
      return supervisor.servers;
    },
  };
}

export type HostService = ReturnType<typeof hostService>;
