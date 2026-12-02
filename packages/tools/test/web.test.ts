import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { htmlToText, isPrivateAddress, webFetchTool } from "../src/web.ts";

let server: Server;
let base: string;
const signal = new AbortController().signal;

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === "/page") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end("<html><head><style>p{}</style><script>alert(1)</script></head><body><h1>Title</h1><p>Hello &amp; welcome</p></body></html>");
    } else if (request.url === "/hop") {
      response.writeHead(302, { Location: "/page" });
      response.end();
    } else if (request.url === "/big") {
      response.writeHead(200, { "Content-Type": "text/plain" });
      response.end("z".repeat(10_000));
    } else {
      response.writeHead(200, { "Content-Type": "image/png" });
      response.end(Buffer.alloc(10));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

const fetchWith = async (url: string, options: Parameters<typeof webFetchTool>[0] = {}) => {
  const tool = webFetchTool(options);
  return tool.run(tool.input.parse({ url }), { signal });
};

describe("web_fetch", () => {
  it("asks before it runs, since the URL leaves the machine", () => {
    expect(webFetchTool().actionClass).toBe("external");
  });

  it.each(["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "172.20.0.1", "100.64.0.1", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::127.0.0.1", "64:ff9b:1::a9fe:a9fe", "168.63.129.16", "not-an-ip"])(
    "treats %s as private", (address) => expect(isPrivateAddress(address)).toBe(true));

  it.each(["93.184.215.14", "2606:4700::1111"])("treats %s as public", (address) => expect(isPrivateAddress(address)).toBe(false));

  it("refuses local addresses, by number and by name", async () => {
    const port = new URL(base).port;
    await expect(fetchWith(`${base}/page`)).rejects.toThrow("private or local");
    await expect(fetchWith(`http://localhost:${port}/page`)).rejects.toThrow("private or local");
    await expect(fetchWith(`http://[::1]:${port}/page`)).rejects.toThrow("private or local");
  });

  it("rejects other schemes before fetching", () => {
    expect(() => webFetchTool().input.parse({ url: "file:///etc/passwd" })).toThrow();
  });

  it("returns page text, follows redirects, caps the size and skips non-text", async () => {
    const page = await fetchWith(`${base}/hop`, { allowPrivateNetwork: true });
    expect(page).toContain(`HTTP 200 from ${base}/page`);
    expect(page).toContain("Title\nHello & welcome");
    expect(page).not.toContain("alert");
    expect(await fetchWith(`${base}/big`, { allowPrivateNetwork: true, maxBytes: 100 })).toContain("[cut at 100 bytes]");
    expect(await fetchWith(`${base}/image`, { allowPrivateNetwork: true })).toContain("content type is image/png");
  });

  it("strips hostile HTML in linear time", () => {
    const started = Date.now();
    htmlToText("<script".repeat(50_000) + "<!--".repeat(50_000) + "<p".repeat(50_000) + "<".repeat(50_000));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(htmlToText("a<script>x</script>b<!-- c -->d<style")).toBe("a b d");
  });
});
