// Web fetch: one GET for a public web page, as text, with a size cap. It never reaches the owner's own network.
import { lookup, type LookupAddress, type LookupOptions } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { defineTool, type Tool } from "@opendual/core/tools";
import { z } from "zod";
import { DOCUMENT_TYPES, documentText, MAX_DOCUMENT_BYTES } from "./documents/read.ts";

const MAX_REDIRECTS = 5;

/** Loopback, private, link-local (cloud metadata), shared, multicast and reserved ranges. */
// Two lists: one BlockList matches IPv4 addresses against IPv6 rules for mapped addresses, which would block every IPv4 site.
const privateV4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
  // Azure's host endpoint: public-looking, but only reachable from inside a VM.
  ["168.63.129.16", 32],
] as const) privateV4.addSubnet(network, prefix, "ipv4");
const privateV6 = new BlockList();
for (const [network, prefix] of [
  // ::/96 and ::ffff:0:0/96 embed IPv4 addresses; the NAT64 prefixes and 2002::/16 can tunnel to them. Public pages need none.
  ["::", 96], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
  ["::ffff:0:0:0", 96], ["2001::", 32], ["fec0::", 10],
] as const) privateV6.addSubnet(network, prefix, "ipv6");

/** This computer's own public addresses, and for IPv6 its whole network, where every device at home has a public address. */
let own = { until: 0, ipv4: new BlockList(), ipv6: new BlockList() };
function isOwnNetwork(address: string, family: "ipv4" | "ipv6"): boolean {
  if (Date.now() > own.until) { // reading them takes several milliseconds, and a page asks many times
    own = { until: Date.now() + 10_000, ipv4: new BlockList(), ipv6: new BlockList() };
    for (const item of Object.values(networkInterfaces()).flat()) {
      if (item) own[item.family === "IPv4" ? "ipv4" : "ipv6"].addSubnet(item.address.split("%")[0]!, item.family === "IPv4" ? 32 : 64, item.family === "IPv4" ? "ipv4" : "ipv6");
    }
  }
  return own[family].check(address, family);
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return privateV4.check(address, "ipv4") || isOwnNetwork(address, "ipv4");
  if (family === 6) return privateV6.check(address, "ipv6") || isOwnNetwork(address, "ipv6");
  return true;
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** Checks every address at connect time, so a name that changes its answer between calls cannot slip through. */
export function publicLookup(hostname: string, options: LookupOptions, callback: LookupCallback): void {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, []);
    if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
      return callback(Object.assign(new Error(`${hostname} points to a private or local network address.`), { code: "EPRIVATE" }), []);
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0]!.address, addresses[0]!.family);
  });
}

/** Drops comments and script-like blocks in one forward pass; lazy regexes go quadratic on unclosed blocks. */
function dropBlocks(html: string): string {
  const open = /<!--|<(script|style|noscript|svg)\b/gi;
  let out = "";
  let at = 0;
  for (let match = open.exec(html); match; match = open.exec(html)) {
    out += `${html.slice(at, match.index)} `;
    const close = new RegExp(match[1] ? `</${match[1]}[^<>]*>` : "-->", "gi");
    close.lastIndex = open.lastIndex;
    // An unclosed block hides the rest of the page.
    at = close.exec(html) ? close.lastIndex : html.length;
    open.lastIndex = at;
  }
  return out + html.slice(at);
}

/** Rough text of an HTML page: no scripts, styles or tags. Every pattern here runs in linear time. */
export function htmlToText(html: string): string {
  return dropBlocks(html)
    .replace(/<\/?(p|div|br|li|tr|h[1-6]|section|article|header|footer|ul|ol|table)\b[^<>]*>/gi, "\n")
    .replace(/<[^<>]*>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/[ \t\f\v\r]+/g, " ")
    .replace(/ *\n[\n ]*/g, "\n")
    .trim();
}

export interface WebFetchOptions {
  maxBytes?: number;
  /** For tests and an owner who wants LAN pages. Off by default. */
  allowPrivateNetwork?: boolean;
}

function get(url: URL, allowPrivate: boolean, signal: AbortSignal): Promise<IncomingMessage> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https pages can be fetched.");
  if (url.username || url.password) throw new Error("URLs with credentials are not fetched.");
  const literal = url.hostname.replace(/^\[|\]$/g, "");
  if (!allowPrivate && isIP(literal) && isPrivateAddress(literal)) throw new Error(`${url.hostname} is a private or local network address.`);
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const request = send(url, {
      // agent: false skips the global agent, so no proxy from the environment resolves names behind the guard's back.
      method: "GET", signal, agent: false, ...(allowPrivate ? {} : { lookup: publicLookup }),
      headers: { "User-Agent": "OpenDual web_fetch", Accept: "text/html, text/plain, application/json, */*;q=0.5" },
    }, resolve);
    request.on("error", reject);
    request.end();
  });
}

async function readCapped(response: IncomingMessage, maxBytes: number): Promise<{ body: Buffer; cut: boolean }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    const room = maxBytes - size;
    chunks.push(chunk.subarray(0, room));
    size += Math.min(chunk.length, room);
    if (chunk.length >= room) {
      response.destroy();
      return { body: Buffer.concat(chunks), cut: true };
    }
  }
  return { body: Buffer.concat(chunks), cut: false };
}

export function webFetchTool(options: WebFetchOptions = {}): Tool {
  const maxBytes = options.maxBytes ?? 512 * 1024;
  const allowPrivate = options.allowPrivateNetwork ?? false;
  return defineTool({
    name: "web_fetch",
    description: "Fetch a public web page, or a PDF, Word, Excel or PowerPoint file, by its address with GET and return its text. Sends nothing but the URL. Local and private network addresses are refused.",
    // The URL itself leaves the machine, so this is not a plain read.
    actionClass: "external",
    looksUp: true,
    input: z.object({ url: z.url({ protocol: /^https?$/ }).max(4000).describe("The full http or https URL") }),
    run: async ({ url }, { signal }) => {
      let target = new URL(url);
      for (let hop = 0; ; hop++) {
        const response = await get(target, allowPrivate, signal);
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if (status >= 300 && status < 400 && location) {
          response.resume();
          if (hop >= MAX_REDIRECTS) throw new Error(`More than ${MAX_REDIRECTS} redirects.`);
          target = new URL(location, target);
          continue;
        }
        const type = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() ?? "";
        const kind = DOCUMENT_TYPES[type];
        if (kind && status < 300) {
          const { body, cut } = await readCapped(response, MAX_DOCUMENT_BYTES);
          return `HTTP ${status} from ${target.href}\n\n${cut ? "Not shown: the file is too large to read." : await documentText(body, kind, signal)}`;
        }
        if (type && !/^text\/|[/+](json|xml)$|^application\/(javascript|x-www-form-urlencoded)$/.test(type)) {
          response.destroy();
          return `HTTP ${status} from ${target.href}\nNot shown: the content type is ${type}, not text.`;
        }
        const { body, cut } = await readCapped(response, maxBytes);
        // ponytail: UTF-8 only; pages in other charsets come back garbled. Decode by charset if that shows up.
        const raw = body.toString("utf8");
        const text = type === "text/html" || type === "application/xhtml+xml" ? htmlToText(raw) : raw;
        return `HTTP ${status} from ${target.href}\n\n${text}${cut ? `\n[cut at ${maxBytes} bytes]` : ""}`;
      }
    },
  });
}
