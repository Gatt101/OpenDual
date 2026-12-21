import { request } from "node:http";
import { pairingViewSchema, phoneStateSchema } from "@opendual/protocol/controls";
import type { PhoneControl } from "./owner-controls.ts";

/** One command to the phone companion's private socket. File permissions decide who may send one. */
export function adminCommand(path: string, verb: string, id?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: path, path: `/${encodeURIComponent(verb)}${id === undefined ? "" : "/" + encodeURIComponent(id)}`,
      method: "POST", signal: AbortSignal.timeout(5_000) }, (res) => {
      res.setEncoding("utf8");
      let reply = "";
      res.on("data", (part: string) => { reply += part; });
      res.on("error", reject);
      res.on("end", () => res.statusCode === 200 ? resolve(reply) : reject(new Error(reply.trim())));
    });
    req.on("error", reject);
    req.end();
  });
}

/** Phone access on a server, where the companion is a service of its own next to the host. */
export function serverPhone(socket: string): PhoneControl {
  const ask = async (verb: string, id?: string): Promise<unknown> => {
    let reply: string;
    try {
      reply = await adminCommand(socket, verb, id);
    } catch (error) {
      if (error instanceof Error && "code" in error) throw new Error("Phone access is not running on this server.", { cause: error });
      throw error;
    }
    return JSON.parse(reply);
  };
  const state = async () => phoneStateSchema.parse(await ask("state"));
  return {
    state,
    enable: async (on) => phoneStateSchema.parse(await ask(on ? "on" : "off")),
    pair: async () => pairingViewSchema.parse(await ask("offer")),
    revoke: async (id) => { await ask("remove", id); return state(); },
    cancelPairing: async (id) => { await ask("cancel", id); },
  };
}
