// The only way out for a bot's browser: a proxy on this computer that refuses every private or local address. The
// browser resolves no names itself, so a page cannot reach the owner's router, their other programs or this host.
import { createServer, request, type IncomingMessage, type RequestOptions, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import { connect, isIP, type AddressInfo, type LookupFunction, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { join, openSite } from "@opendual/tools/commands";
import { isPrivateAddress, publicLookup } from "@opendual/tools/web";
import { LOOPBACK } from "./config.ts";

export interface GuardedProxy { url: string; close(): void }

const HERE = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** With `sites`, the socket of a server's place for commands, "localhost" is that place, where bots try out what they build. It is never this host. */
export async function guardedProxy({ allowPrivateNetwork = false, sites }: { allowPrivateNetwork?: boolean; sites?: string } = {}): Promise<GuardedProxy> {
  const lookup = allowPrivateNetwork ? undefined : publicLookup as LookupFunction;
  /** The lookup checks names. An address needs no lookup, so it is checked here. */
  const target = (url: URL) => {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (!allowPrivateNetwork && isIP(host) && isPrivateAddress(host)) throw new Error("private");
    return host;
  };
  const sockets = new Set<Duplex>();
  const server: Server = createServer((incoming: IncomingMessage, response: ServerResponse) => {
    const refuse = (why = "OpenDual could not open this address.") => { if (response.headersSent) response.destroy(); else response.writeHead(403).end(why); };
    try {
      const url = new URL(incoming.url ?? "");
      if (url.protocol !== "http:") throw new Error("Only http is forwarded.");
      const { "proxy-connection": _one, "proxy-authorization": _two, ...headers } = incoming.headers;
      const send = (way: RequestOptions) => {
        const outgoing = request({ path: `${url.pathname}${url.search}`, method: incoming.method, headers, ...way }, (answer) => {
          answer.on("error", () => response.destroy());
          // A site can answer with a status or headers Node will not write. That ends its request, not the host.
          try {
            response.writeHead(answer.statusCode ?? 502, answer.headers);
            answer.pipe(response);
          } catch {
            answer.destroy();
            response.destroy();
          }
        });
        outgoing.on("error", () => refuse());
        response.on("close", () => outgoing.destroy());
        incoming.pipe(outgoing);
      };
      if (!sites || !HERE.has(url.hostname)) return send({ host: target(url), port: url.port || 80, agent: false, ...(lookup && { lookup }) });
      // A page from the internet may link to a bot's own site, not work with it.
      if (headers["sec-fetch-site"] === "cross-site" && headers["sec-fetch-mode"] !== "navigate") return refuse();
      openSite(sites, Number(url.port || 80)).then((site) => {
        if (response.destroyed) site.destroy();
        else send({ createConnection: () => site }); // with any agent, Node would ignore this and connect to this host itself
      }, () => refuse("Nothing answers at this address. Start the site first, with run_shell in the background, and give it a moment.")).catch(() => refuse());
    } catch {
      refuse();
    }
  });
  server.on("connect", (incoming: IncomingMessage, client: Duplex, head: Buffer) => {
    sockets.add(client);
    client.on("close", () => sockets.delete(client));
    let upstream: Socket | undefined;
    client.on("error", () => upstream?.destroy());
    try {
      const url = new URL(`http://${incoming.url}`);
      if (sites && HERE.has(url.hostname)) {
        void openSite(sites, Number(url.port || 80)).then((site) => {
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length) site.write(head);
          join(client, site);
        }, () => client.end("HTTP/1.1 502 Nothing there\r\n\r\n"));
        return;
      }
      upstream = connect({ host: target(url), port: Number(url.port || 80), ...(lookup && { lookup }) }, () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream!.write(head);
        client.pipe(upstream!).pipe(client);
      });
      upstream.on("error", () => client.destroy());
      upstream.on("close", () => client.destroy());
      client.on("close", () => upstream!.destroy());
    } catch {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    }
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  server.listen(0, LOOPBACK);
  await once(server, "listening");
  return {
    url: `http://${LOOPBACK}:${(server.address() as AddressInfo).port}`,
    close: () => { server.close(); server.closeAllConnections(); for (const socket of sockets) socket.destroy(); },
  };
}
