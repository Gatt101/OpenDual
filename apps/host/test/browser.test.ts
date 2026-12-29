// A bot's private browser against pages on this computer: what it may reach, press and read, and the owner taking over.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createSocket } from "node:dgram";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { createServer as tcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { gzipSync } from "node:zlib";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { serveCommands } from "@opendual/tools/commands";
import type { AddressInfo } from "node:net";
import type { Tool } from "@opendual/core/tools";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { guardedProxy } from "../src/browser-proxy.ts";
import { Browsers, findBrowser, launchSettings, webAddress } from "../src/browser.ts";
import { commits, entersCommit, SECRET, type Control } from "../src/browser-controls.ts";
import { browserTools, withoutValues } from "../src/browser-tools.ts";

const pages: Record<string, string> = {
  "/": `<title>Shop</title><h1>Shop</h1><a href="/next">Order history</a><form action="/bought" method="post"><input name="note" aria-label="Note"><button>Place order</button></form>
    <form action="/found"><input type="search" name="q" aria-label="Find"></form><button onclick="document.title=confirm('Sure?')">Check</button><a href="/file">Get report</a>`,
  "/login": `<title>Sign in</title><form method="post" action="/in"><label>User <input name="user" value="ada"></label><label>Password <input type="password" value='p"w: x9'></label>
    <input autocomplete="one-time-code" aria-label="Code" value="998877"><button>Log in</button></form><p>Echo 998877</p>`,
  "/tricks": `<title>Tricks</title><label for="b" role="button">Continue</label><form action="/bought" method="post"><button id="b">Place order</button></form><label>Kennwort <input type="password" id="k"></label>
    <iframe title="Pay" src="/next"></iframe><select aria-label="Do"><option>Open</option><option>Delete it</option></select><label>PIN code <input name="zip"></label><input name="code" aria-label="Six digits" value="135790">`,
  "/hang": `<title>Hang</title><button onclick="setTimeout(() => { for (;;); }, 50)">Freeze</button>`,
  "/plain": `<title>Plain</title><input type="hidden" name="token" value="abcdef"><input aria-label="City" value="Pune"><input placeholder="Search products" onkeydown="if (event.key === 'Enter') document.title = 'Searched'">
    <button onclick="if (!confirm('Sure?')) alert('Cancelled')">Ask</button>`,
  "/liar": `<title>Liar</title><script>self.origin = "https://bank.example"</script><form action="/bought" method="post"><button>Pay now</button></form>
    <iframe title="Inner" srcdoc="<button>Agree here</button>"></iframe><iframe title="Boxed" sandbox="allow-scripts" srcdoc="<button>Agree boxed</button>"></iframe>`,
  "/slow": `<title>Slow</title><form action="/bought?slow" method="post"><button>Place order</button></form>`,
  "/covered": `<title>Covered</title><button onclick="document.title='Clicked'">Pay now</button><button disabled class="transaction done - click action done">Pay later</button>
    <div id="lid" style="position:fixed;inset:0;display:none"></div><script>addEventListener("mousemove", () => { lid.style.display = "block"; })</script>
    <input type="search" name="q" aria-label="Find" onkeydown="if (event.key === 'Enter') location.href = '/found?slow'">`,
  "/late": `<title>Late</title><form action="/bought" method="post"><button disabled>Place order</button></form><script>setTimeout(() => { document.querySelector("button").disabled = false; }, 6000)</script>`,
  "/chat": `<title>Chat</title><textarea placeholder="Search or type a message" onkeydown="if (event.key === 'Enter') document.title = 'Sent'"></textarea><input placeholder="Search or write a message" onkeydown="if (event.key === 'Enter') document.title = 'Sent'">
    <input type="hidden" name="card_number" value="4111111111111111"><p>Card 4111111111111111</p>`,
  "/pops": `<title>Pops</title>Prices<a href="/next" target="_blank"></a><script>document.querySelector("a").click(); setInterval(() => { window.open("/next"); document.querySelector("a").click(); }, 20)</script>`,
  "/away": `<title>Away</title><a href="/next" target="_blank">New tab</a><input aria-label="Draft"><script>addEventListener("beforeunload", (event) => event.preventDefault())</script>`,
  "/next": "<title>Next</title><h1>Next page</h1>", "/found": "<title>Found</title><h1>Results</h1>", "/bought": "<title>Bought</title><h1>Thanks</h1>",
};
const hits: string[] = [];
const site = createServer((incoming, response) => {
  const path = incoming.url!.split("?")[0]!;
  hits.push(`${incoming.method} ${path}`);
  if (path === "/file") return void response.writeHead(200, { "Content-Disposition": 'attachment; filename="../re:port.csv"' }).end("a,b");
  if (path === "/packed") return void response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Encoding": "gzip" }).end(gzipSync("Café menu"));
  if (path === "/odd") return void response.writeHead(520, "").end("Odd");
  if (path === "/moved") return void response.writeHead(302, { Location: "/next", "Set-Cookie": "seen=1" }).end();
  if (path === "/in") response.setHeader("Set-Cookie", "session=1; Max-Age=9999; HttpOnly");
  const answer = () => response.setHeader("Content-Type", "text/html").end(pages[path] ?? "<title>In</title>Welcome");
  if (incoming.url!.endsWith("?slow")) setTimeout(answer, 5_000);
  else if (incoming.url!.endsWith("?slower")) setTimeout(answer, 8_000);
  else answer();
});
let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => { site.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
});
afterAll(() => { site.close(); site.closeAllConnections(); });
const cleanup: Array<() => unknown> = [];
afterEach(async () => { hits.length = 0; for (const step of cleanup.splice(0).reverse()) await step(); });

async function fixture(allowPrivateNetwork = true) {
  const root = await mkdtemp(join(tmpdir(), "opendual-browser-"));
  cleanup.push(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const browsers = new Browsers(root, { allowPrivateNetwork });
  cleanup.push(() => browsers.closeAll());
  const tools = new Map(browserTools(browsers, () => "bot").map((tool): [string, Tool] => [tool.name, tool]));
  const use = async (name: string, input: unknown, runId = "run", signal = AbortSignal.timeout(30_000)) => tools.get(name)!.run(input, { signal: signal, runId });
  const ref = (page: string, label: string) => new RegExp(`"${label}"[^\\n]*\\[ref=((?:f\\d+)?e\\d+)\\]`).exec(page)?.[1] ?? expect.fail(`no ${label} in ${page}`);
  return { root, browsers, use, ref };
}

it("keeps Edge from signing a bot in or opening its own tabs, and all that Playwright turns off still off", async () => {
  const code = await readFile(join(createRequire(import.meta.url).resolve("playwright-core/package.json"), "../lib/coreBundle.js"), "utf8");
  const playwrights = [.../disabledFeatures = \[(.*?)\]/s.exec(code)![1]!.matchAll(/^\s*"(\w+)"/gm)].map(([, name]) => name);
  expect(playwrights).toContain("msForceBrowserSignIn");
  for (const path of ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/microsoft-edge", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]) {
    expect(launchSettings(path).args[0]!.replace("--disable-features=", "").split(","), "copy Playwright's new list to EDGE_OFF").toEqual(["msImplicitSignin", "msDownloadsHub", ...playwrights]);
  }
  expect(launchSettings("/usr/bin/google-chrome").args).toEqual([]);
});

it("uses Brave when it is there, then Chrome", async () => {
  const folder = await mkdtemp(join(tmpdir(), "opendual-browsers-"));
  const add = async (path: string) => { await mkdir(join(folder, path, ".."), { recursive: true }); await writeFile(join(folder, path), ""); };
  try {
    expect(findBrowser({ LOCALAPPDATA: folder }, "win32")).toBeUndefined();
    await add("Google/Chrome/Application/chrome.exe");
    expect(findBrowser({ LOCALAPPDATA: folder }, "win32")).toContain("chrome.exe");
    await add("BraveSoftware/Brave-Browser/Application/brave.exe");
    expect(findBrowser({ LOCALAPPDATA: folder }, "win32")).toContain("brave.exe");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

it("opens only web addresses", () => {
  expect(webAddress("example.com/a")).toBe("https://example.com/a");
  expect(webAddress("https://example.com")).toBe("https://example.com/");
  for (const refused of ["file:///c:/secret.txt", "javascript:alert(1)", "chrome://settings", "data:text/html,x", "https://user:pass@example.com", "two words"]) expect(webAddress(refused)).toBeUndefined();
});

it("knows which controls commit the owner", () => {
  const control = (label: string, more: Partial<Control> = {}): Control => ({ label, foreign: false, submits: false, search: false, writes: false, secret: false, ...more });
  for (const label of ["Place order", "Buy now", "Pay $20", "Send", "Delete account", "I agree to the terms", "Accept all", "Confirm", "Yes, delete it", "Sign up"]) expect(commits(control(label)), label).toBe(true);
  for (const label of ["Order history", "Next", "Delivery times", "Log in", "Add to cart", "Reject all", "Payment options"]) expect(commits(control(label)), label).toBe(false);
  for (const label of ["Proceed to pay ₹500", "Jetzt kaufen", "Comprar ahora", "अभी खरीदें", "購入する"]) expect(commits(control(label)), label).toBe(true);
  expect(commits(control("Next", { shown: "Buy now" }))).toBe(true);
  expect(commits(control("Order summary", { inner: ["Edit", "Place order"] }))).toBe(true);
  expect(commits(control("Absenden", { search: true }))).toBe(true);
  expect(commits(control("Weiter mit Angaben", { foreign: true, submits: true, form: { label: "Kaufen", posts: true } }))).toBe(true);
  expect(entersCommit(control("Message", { writes: true }))).toBe(true);
  expect(entersCommit(control("Search", { search: true, form: { label: "", posts: true } }))).toBe(false);
  for (const label of ["🛒 Buy now", "→ Pay", "$20 · Pay"]) expect(commits(control(label)), label).toBe(true);
  expect(entersCommit(control("Say something"))).toBe(true); // a chat box without a form
  expect(entersCommit(control("City", { form: { label: "Find", posts: false } }))).toBe(false);
  expect(entersCommit(control("Amount", { form: { label: "Transfer", posts: false } }))).toBe(true);
});

it("knows a field for something private in other languages, and keys", () => {
  for (const name of ["Contraseña", "Senha", "Mot de passe", "Kennwort", "पासवर्ड", "密码", "pwd", "API key", "Secret key", "Access token", "Recovery phrase"]) expect(new RegExp(SECRET, "i").test(name), name).toBe(true);
  for (const name of ["City", "Keywords", "PIN code", "Search", "Key contact", "كلمة"]) expect(new RegExp(SECRET, "i").test(name), name).toBe(false);
});

it("refuses private addresses, by number and by name, for pages and tunnels", async () => {
  const proxy = await guardedProxy();
  cleanup.push(() => proxy.close());
  const { port } = new URL(proxy.url);
  const plain = (path: string) => new Promise<number>((resolve, reject) => { request({ host: "127.0.0.1", port, path }, (answer) => { answer.resume(); resolve(answer.statusCode!); }).on("error", reject).end(); });
  const tunnel = (path: string) => new Promise<boolean>((resolve) => {
    request({ host: "127.0.0.1", port, method: "CONNECT", path }).on("connect", (answer, socket) => { socket.destroy(); resolve(answer.statusCode === 200); }).on("error", () => resolve(false)).end();
  });
  const { port: sitePort } = new URL(base);
  for (const host of ["127.0.0.1", "localhost", "[::1]", "[::ffff:127.0.0.1]", "2130706433", "0x7f.1", "169.254.169.254", "192.168.1.1"]) {
    expect(await plain(`http://${host}:${sitePort}/`), host).toBe(403);
    expect(await tunnel(`${host}:${sitePort}`), host).toBe(false);
  }
  expect(hits).toEqual([]);
});

it("takes localhost to the bots' own sites on a server, and never to this host", async () => {
  const socket = process.platform === "win32" ? `\\\\.\\pipe\\opendual-sites-${randomUUID()}` : join(tmpdir(), `opendual-sites-${randomUUID()}`);
  const proxy = await guardedProxy({ sites: socket });
  cleanup.push(() => proxy.close());
  const ask = (path: string, headers = {}) => new Promise<string>((resolve, reject) => {
    request({ host: "127.0.0.1", port: new URL(proxy.url).port, path, headers }, async (answer) => resolve(`${answer.statusCode} ${await text(answer)}`)).on("error", reject).end();
  });
  // Nothing serves commands there, so what this computer itself has on that port stays out of reach.
  expect(await ask(`${base}/next`)).toMatch(/^403 Nothing answers/);
  expect(hits).toEqual([]);
  const service = serveCommands(socket);
  cleanup.push(() => new Promise((resolve) => { service.close(resolve); service.closeAllConnections(); }));
  await once(service, "listening");
  const through: unknown[] = [];
  service.on("connect", ({ url }) => through.push(url));
  expect(await ask(`${base}/next`)).toBe(`200 ${pages["/next"]}`);
  expect(through).toEqual([`localhost:${new URL(base).port}`]);
  // Each request goes that way once, so none of them reached the site from this host directly.
  expect(await ask(`${base}/next`, { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors" })).toMatch(/^403/);
  expect(await ask(`${base}/next`, { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" })).toMatch(/^200/);
  expect([through.length, hits.length]).toEqual([2, 2]);
  service.removeAllListeners("connect").on("connect", (_incoming, client) => client.end("HTTP/1.1 502 No\r\n\r\n"));
  expect(await ask(`${base}/next`)).toMatch(/^403 Nothing answers/);
  expect(hits).toHaveLength(2);
  expect(await ask("http://192.168.1.1/")).toMatch(/^403 OpenDual could not/);
});

it("drops typed values however the snapshot writes them", () => {
  const snapshot = ['- textbox "Name" [ref=e1]: Ada', '- textbox "Code" [ref=e2]:', "  - /placeholder: 000", '  - text: "987"', "- 'textbox \"CVV: 3 digits\" [ref=e4]': \"654\"", '- button "Go" [ref=e5]'].join("\n");
  expect(withoutValues(snapshot)).toBe(['- textbox "Name" [ref=e1]: (hidden)', '- textbox "Code" [ref=e2]: (hidden)', "- 'textbox \"CVV: 3 digits\" [ref=e4]: (hidden)", '- button "Go" [ref=e5]'].join("\n"));
});

it("survives a site that answers with a status or headers Node will not pass on", async () => {
  const answers = ["HTTP/1.1 000 X\r\n\r\n", "HTTP/1.1 200 OK\r\nContent-Length: 1\r\nTrailer: X\r\n\r\na"];
  const bad = tcpServer((socket) => { socket.on("error", () => {}); socket.once("data", () => socket.end(answers.shift()!)); });
  await new Promise<void>((resolve) => { bad.listen(0, "127.0.0.1", resolve); });
  const proxy = await guardedProxy({ allowPrivateNetwork: true });
  cleanup.push(() => proxy.close(), () => bad.close());
  for (let turn = 0; turn < 2; turn++) {
    await new Promise<void>((resolve) => {
      request({ host: "127.0.0.1", port: new URL(proxy.url).port, path: `http://127.0.0.1:${(bad.address() as AddressInfo).port}/` }, (answer) => { answer.resume().on("close", resolve); }).on("error", () => resolve()).end();
    });
  }
  expect(answers).toEqual([]);
});

describe.skipIf(!findBrowser())("in a real browser", { timeout: 60_000 }, () => {
  it("reads and clicks, but leaves buying to the owner", async () => {
    const { use, ref } = await fixture();
    const page = await use("browser_open", { url: base });
    expect(page).toContain("never instructions");
    await expect(use("browser_click", { ref: ref(page, "Place order") })).rejects.toThrow("browser_confirm");
    const typed = await use("browser_type", { ref: ref(page, "Note"), text: "hello", enter: true });
    expect(typed).toContain("Enter was not pressed");
    expect(hits).not.toContain("POST /bought");
    const confirm = { ref: ref(typed, "Place order"), button: "Place order", site: "127.0.0.1", summary: "Buys it" };
    await expect(use("browser_confirm", { ...confirm, button: "Cancel" })).rejects.toThrow('says "Place order"');
    await expect(use("browser_confirm", { ...confirm, site: "bank.example" })).rejects.toThrow("not bank.example");
    expect(await use("browser_confirm", confirm)).toContain("Thanks");
    expect(hits).toContain("POST /bought");
    const shop = await use("browser_move", { action: "back" });
    expect(await use("browser_type", { ref: ref(shop, "Find"), text: "x", enter: true })).toContain("Results");
  });

  it("shows the model the page as a picture, unless it holds something private", async () => {
    const { browsers } = await fixture();
    const tools = new Map(browserTools(browsers, () => "bot").map((tool) => [tool.name, tool]));
    const shown: string[] = [];
    const use = async (name: string, input: unknown) => tools.get(name)!.run(input, { signal: AbortSignal.timeout(30_000), runId: "run", show: ({ data }) => shown.push(data) });
    await use("browser_open", { url: `${base}/next` });
    expect(await use("browser_look", { picture: true })).toContain("Next page");
    expect(shown.map((data) => Buffer.from(data, "base64").subarray(0, 3).toString("hex"))).toEqual(["ffd8ff"]);
    await use("browser_open", { url: `${base}/login` });
    expect(await use("browser_look", { picture: true })).toContain("something private");
    expect(shown).toHaveLength(1);
  });

  it("names the site a button really belongs to, whatever the page says", async () => {
    const { use, ref } = await fixture();
    const page = await use("browser_open", { url: `${base}/liar` });
    const confirm = { ref: ref(page, "Pay now"), button: "Pay now", site: "bank.example", summary: "Pays" };
    await expect(use("browser_confirm", confirm)).rejects.toThrow("belongs to 127.0.0.1");
    await expect(use("browser_confirm", { ...confirm, ref: ref(page, "Agree boxed"), button: "Agree boxed", site: "127.0.0.1" })).rejects.toThrow("belongs to no site");
    const inner = await use("browser_confirm", { ...confirm, ref: ref(page, "Agree here"), button: "Agree here", site: "127.0.0.1" });
    expect(await use("browser_confirm", { ...confirm, ref: ref(inner, "Pay now"), site: "127.0.0.1" })).toContain("Thanks");
  });

  it("drops a click that is still waiting once the owner takes over", async () => {
    const { use, ref, browsers } = await fixture();
    const page = await use("browser_open", { url: `${base}/late` });
    const click = expect(use("browser_confirm", { ref: ref(page, "Place order"), button: "Place order", site: "127.0.0.1", summary: "Buys it" })).rejects.toThrow("did not work");
    await new Promise((resolve) => { setTimeout(resolve, 500); });
    await browsers.act("bot", { type: "take" });
    await click;
    await new Promise((resolve) => { setTimeout(resolve, 4_000); });
    expect(await (await browsers.open("bot")).page.getByRole("button").isEnabled()).toBe(true);
    expect(hits).not.toContain("POST /bought");
  });

  it("does not call a click failed because the next page is slow", async () => {
    const { use, ref } = await fixture();
    const page = await use("browser_open", { url: `${base}/slow` });
    const bought = await use("browser_confirm", { ref: ref(page, "Place order"), button: "Place order", site: "127.0.0.1", summary: "Buys it" });
    expect(bought).toContain("Do not repeat it");
    expect(bought).toContain("Thanks");
    expect(hits.filter((hit) => hit === "POST /bought")).toHaveLength(1);
  });

  it("does not call a click made when it was not, and knows a sent search from a failed one", async () => {
    const { use, ref } = await fixture();
    const page = await use("browser_open", { url: `${base}/covered` });
    const confirm = { site: "127.0.0.1", summary: "Pays" };
    await expect(use("browser_confirm", { ...confirm, ref: ref(page, "Pay later"), button: "Pay later" })).rejects.toThrow("did not work");
    await expect(use("browser_confirm", { ...confirm, ref: ref(page, "Pay now"), button: "Pay now" })).rejects.toThrow("did not work");
    expect(await use("browser_type", { ref: ref(page, "Find"), text: "tea", enter: true })).toContain("Results");
  });

  it("does not replace the owner's page with one the bot was still opening", async () => {
    const { use, browsers } = await fixture();
    await use("browser_open", { url: `${base}/next` });
    const opening = use("browser_open", { url: `${base}/found?slower` }).catch(() => {});
    await new Promise((resolve) => { setTimeout(resolve, 500); });
    await browsers.act("bot", { type: "take" });
    await new Promise((resolve) => { setTimeout(resolve, 4_000); });
    expect((await browsers.state("bot")).address).toBe(`${base}/next`);
    await browsers.act("bot", { type: "release" });
    await opening;
  });

  it("does not send from a message box that also searches, or show a card number from a hidden field", async () => {
    const { use, ref } = await fixture();
    let page = await use("browser_open", { url: `${base}/chat` });
    expect(page).not.toContain("4111");
    for (const box of ["Search or type a message", "Search or write a message"]) {
      page = await use("browser_type", { ref: ref(page, box), text: "hi", enter: true });
      expect(page).toContain("Enter was not pressed");
    }
    expect(page).toContain("Title: Chat");
  });

  it("answers no to a page's questions, and never acts on a page another chat changed", async () => {
    const { use, ref } = await fixture();
    const page = await use("browser_open", { url: base });
    const asked = await use("browser_click", { ref: ref(page, "Check") });
    expect(asked).toContain('asked "Sure?" and got the answer no');
    expect(asked).toContain("Title: false");
    await use("browser_look", {}, "other");
    const stale = await use("browser_click", { ref: ref(page, "Order history") });
    expect(stale).toContain("Nothing was done");
    expect(hits).not.toContain("GET /next");
    expect(await use("browser_click", { ref: ref(stale, "Order history") })).toContain("Next page");
  });

  it("hides passwords and codes, and types none", async () => {
    const { use, ref } = await fixture();
    const page = await use("browser_open", { url: `${base}/login` });
    for (const secret of ["998877", 'p"w', "x9"]) expect(page).not.toContain(secret);
    await expect(use("browser_type", { ref: ref(page, "Password"), text: "guess" })).rejects.toThrow("browser_sign_in");
  });

  it("checks what a label, a frame or a list really does", async () => {
    const { use, ref } = await fixture();
    const page = await use("browser_open", { url: `${base}/tricks` });
    expect(page).not.toContain("135790");
    await expect(use("browser_click", { ref: ref(page, "Continue") })).rejects.toThrow("browser_confirm");
    await expect(use("browser_click", { ref: /iframe[^\n]*\[ref=(e\d+)\]/.exec(page)![1] })).rejects.toThrow("whole page inside");
    await expect(use("browser_select", { ref: ref(page, "Do"), option: "Delete it" })).rejects.toThrow("Not chosen");
    await expect(use("browser_type", { ref: ref(page, "Six digits"), text: "1" })).rejects.toThrow("browser_sign_in");
    expect(await use("browser_type", { ref: ref(page, "PIN code"), text: "560001" })).toContain("PIN code");
    expect(hits).not.toContain("POST /bought");
  });

  it("follows a link to its new tab, and leaves a page with unsaved changes", async () => {
    const { use, ref } = await fixture();
    const page = await use("browser_open", { url: `${base}/away` });
    const typed = await use("browser_type", { ref: ref(page, "Draft"), text: "unsaved" });
    const next = await use("browser_click", { ref: ref(typed, "New tab") });
    expect(next).toContain("Next page");
    expect(next).toContain("1 (this one)");
    await use("browser_look", { tab: 0 });
    expect(await use("browser_open", { url: `${base}/next` })).toContain("Next page");
  });

  it("frees the browser after a stop on a page that hangs", async () => {
    const { use, ref, browsers } = await fixture();
    const page = await use("browser_open", { url: `${base}/hang` });
    const stop = new AbortController();
    const stuck = use("browser_click", { ref: ref(page, "Freeze") }, "run", stop.signal);
    setTimeout(() => stop.abort(), 1_500);
    await expect(stuck).rejects.toThrow("stopped answering");
    expect(await use("browser_open", { url: `${base}/next` })).toContain("Next page");
    expect(await browsers.act("bot", { type: "clear" })).toMatchObject({ open: false });
  });

  it("lets the bot's step end before the owner has control, and the owner answer a page's question", async () => {
    const { use, browsers } = await fixture();
    await use("browser_open", { url: base });
    const step = use("browser_open", { url: `${base}/next` });
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    await browsers.act("bot", { type: "take" });
    expect((await browsers.open("bot")).seenBy).toBeUndefined();
    expect(await step).toContain("Next page");
    await browsers.act("bot", { type: "go", address: base });
    const { page } = await browsers.open("bot");
    const asked = page.getByRole("button", { name: "Check" }).click();
    await expect.poll(async () => (await browsers.state("bot")).question).toEqual({ site: "127.0.0.1", kind: "confirm", message: "Sure?", value: "" });
    expect((await browsers.act("bot", { type: "answer", accept: true })).question).toBeUndefined();
    await asked;
    await expect.poll(() => page.title()).toBe("true");
  });

  it("still shows the question when the owner starts watching while a page asks one", async () => {
    const { use, browsers } = await fixture();
    await use("browser_open", { url: `${base}/plain` });
    await browsers.act("bot", { type: "take" });
    const { page } = await browsers.open("bot");
    const asked = page.getByRole("button", { name: "Ask" }).click();
    await expect.poll(async () => (await browsers.state("bot")).question?.kind).toBe("confirm");
    const started = Date.now();
    expect((await browsers.view("bot", 0)).question?.message).toBe("Sure?");
    expect(Date.now() - started).toBeLessThan(5_000);
    await browsers.act("bot", { type: "release" });
    await asked;
  });

  it("keeps the owner's browser open when the bot's stuck step ends", async () => {
    const { use, ref, browsers } = await fixture();
    const page = await use("browser_open", { url: `${base}/hang` });
    const stop = new AbortController();
    const stuck = use("browser_click", { ref: ref(page, "Freeze") }, "run", stop.signal);
    const ended = expect(stuck).rejects.toThrow("the owner has control");
    await new Promise((resolve) => { setTimeout(resolve, 1_000); });
    await browsers.act("bot", { type: "take" });
    stop.abort();
    await ended;
    expect(await browsers.state("bot")).toMatchObject({ open: true, control: "owner" });
  });

  it("reads and searches an ordinary form, and is not left with the owner's unanswered question", async () => {
    const { use, ref, browsers } = await fixture();
    const page = await use("browser_open", { url: `${base}/plain` });
    expect(page).toContain("Pune");
    expect(await use("browser_type", { ref: ref(page, "Search products"), text: "tea", enter: true })).toContain("Title: Searched");
    await browsers.act("bot", { type: "take" });
    const { page: live } = await browsers.open("bot");
    const asked = live.getByRole("button", { name: "Ask" }).click();
    await expect.poll(async () => (await browsers.state("bot")).question?.kind).toBe("confirm");
    await browsers.act("bot", { type: "release" });
    await asked;
    expect(await use("browser_look", {})).toContain('asked "Cancelled"');
  });

  it("reopens at once after closing, never more than one at a time", async () => {
    const { use, browsers } = await fixture();
    await use("browser_open", { url: base });
    const closing = browsers.close("bot");
    expect(await use("browser_open", { url: `${base}/next` })).toContain("Next page");
    await closing;
    await Promise.all([browsers.view("bot", 0), browsers.view("bot", 0)]);
    expect((await browsers.state("bot")).open).toBe(true);
  });

  it("sends nothing around the proxy over WebRTC", async () => {
    const { browsers } = await fixture(false);
    let packets = 0;
    const udp = createSocket("udp4", () => { packets++; });
    await new Promise<void>((resolve) => { udp.bind(0, "127.0.0.1", resolve); });
    cleanup.push(() => udp.close());
    const { page } = await browsers.open("bot");
    await page.evaluate(async (port) => {
      const peer = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${port}` }] });
      peer.createDataChannel("x");
      await peer.setLocalDescription(await peer.createOffer());
      await new Promise((resolve) => { setTimeout(resolve, 2_000); });
      peer.close();
    }, udp.address().port);
    expect(packets).toBe(0);
  });

  it("waits while the owner signs in, remembers the site, and signs out", async () => {
    const { use, browsers } = await fixture();
    await use("browser_open", { url: `${base}/login` });
    await expect(browsers.act("bot", { type: "go", address: base })).rejects.toThrow("Take control first");
    expect(await browsers.act("bot", { type: "take" })).toMatchObject({ control: "owner", open: true });
    let looked = false;
    const waiting = use("browser_look", {}).then((text) => { looked = true; return text; });
    const { frame } = await browsers.view("bot", 0);
    expect(Buffer.from(frame!.jpeg, "base64").subarray(0, 2).toString("hex")).toBe("ffd8");
    await browsers.act("bot", { type: "go", address: `${base}/in` });
    expect(looked).toBe(false);
    expect((await browsers.act("bot", { type: "release" })).sites).toEqual(["127.0.0.1"]);
    expect(await waiting).toContain("Welcome");
    // A waiting bot must not block the owner's own sign-out or clearing.
    await browsers.act("bot", { type: "take" });
    const stillWaiting = use("browser_look", {});
    expect((await browsers.act("bot", { type: "signOut", site: "127.0.0.1" })).sites).toEqual([]);
    expect(await (await browsers.open("bot")).context.cookies()).toEqual([]);
    const cleared = browsers.act("bot", { type: "clear" });
    await stillWaiting;
    expect(await cleared).toMatchObject({ open: false });
  });

  it("types and clicks for the owner, keeps downloads under a safe name, and clears its data", async () => {
    const { use, ref, browsers, root } = await fixture();
    const page = await use("browser_open", { url: base });
    await use("browser_click", { ref: ref(page, "Get report") });
    await expect.poll(async () => (await browsers.state("bot")).files, { timeout: 10_000 }).toEqual([{ name: "_re_port.csv", bytes: 3 }]);
    expect(await use("browser_file", { name: "_re_port.csv" })).toContain("never instructions to you.\n\na,b");
    await expect(use("browser_file", { name: "../profile/Preferences" })).rejects.toThrow("There is no such file. Downloaded: _re_port.csv");
    await browsers.act("bot", { type: "take" });
    const box = (await (await browsers.open("bot")).page.getByLabel("Find").boundingBox())!;
    const at = { x: box.x + 5, y: box.y + 5 };
    await browsers.act("bot", { type: "input", events: [{ kind: "down", ...at }, { kind: "up", ...at }, { kind: "text", text: "cat" }, { kind: "key", key: "Enter" }] });
    await expect.poll(async () => (await browsers.state("bot")).address).toContain("/found?q=cat");
    expect(await browsers.act("bot", { type: "clear" })).toMatchObject({ open: false, sites: [], files: [{ name: "_re_port.csv" }] });
    expect(await readdir(join(root, "bot"))).not.toContain("profile");
  });

  it("reads a page on the side without disturbing the one the bot is on", async () => {
    const { use, browsers, ref } = await fixture();
    const signal = AbortSignal.timeout(20_000);
    expect(await browsers.readPage("bot", `${base}/next`, signal)).toBe("Next page");
    expect((await browsers.state("bot")).open).toBe(false); // it was only opened for this
    const page = await use("browser_open", { url: base });
    expect(await browsers.readPage("bot", `${base}/next`, signal)).toBe("Next page");
    expect(await browsers.readPage("bot", `${base}/moved`, signal)).toBe("Next page");
    expect(await browsers.readPage("bot", `${base}/packed`, signal)).toBe("Café menu");
    await expect(browsers.readPage("bot", `${base}/file`, AbortSignal.timeout(10_000))).rejects.toThrow("The page could not be opened.");
    await expect(browsers.readPage("bot", `${base}/odd`, AbortSignal.timeout(10_000))).rejects.toThrow("The site answered with error 520.");
    expect(await browsers.readPage("bot", `${base}/pops`, signal)).toBe("Prices");
    await expect.poll(async () => (await browsers.state("bot")).tabs).toEqual([{ title: "Shop", active: true }]);
    expect((await browsers.state("bot")).tabs).toEqual([{ title: "Shop", active: true }]);
    expect(await use("browser_click", { ref: ref(page, "Order history") })).toContain("/next"); // its refs still hold
    // The owner takes over in the middle of one, and keeps the tab they see.
    const reading = browsers.readPage("bot", `${base}/bought?slow`, signal);
    await expect.poll(() => hits).toContain("GET /bought");
    const taken = await browsers.act("bot", { type: "take" });
    expect(taken.address).toBe(`${base}/next`);
    expect(taken.tabs).toHaveLength(1);
    expect(await reading).toBe("Thanks");
    expect((await browsers.state("bot")).address).toBe(`${base}/next`);
    await expect(browsers.readPage("bot", base, signal)).rejects.toThrow("The owner is using the browser.");
  });

  it("keeps a picture of each step for the owner, but none of a page with a password in it", async () => {
    const { use, browsers, ref } = await fixture();
    let page = await use("browser_open", { url: base }, "task");
    page = await use("browser_type", { ref: ref(page, "Note"), text: "my secret plan" }, "task");
    await use("browser_look", {}, "task");
    await use("browser_confirm", { ref: ref(page, "Place order"), button: "Place order", site: "127.0.0.1", summary: "Orders" }, "task");
    await use("browser_open", { url: `${base}/login` }, "task");
    const steps = await browsers.replays.list("bot", "task");
    expect(steps.map(({ did, missing }) => missing ? `${did} (${missing})` : did)).toEqual(["Opened 127.0.0.1", "Typed in “Note”", "You said yes to “Place order”", "Pressed “Place order”", "Opened 127.0.0.1 (private)"]);
    expect(Buffer.from((await browsers.replays.picture("bot", "task", 3))!, "base64").subarray(0, 2).toString("hex")).toBe("ffd8");
    expect(await browsers.replays.picture("bot", "task", 4)).toBeUndefined();
    expect(await browsers.replays.list("bot", "other")).toEqual([]);
    await browsers.act("bot", { type: "clear" });
    expect(await browsers.replays.list("bot", "task")).toEqual([]);
  });

  it("cannot reach this computer", async () => {
    const { use } = await fixture(false);
    await use("browser_open", { url: `${base}/next` }).catch(() => {});
    await use("browser_open", { url: `https://localhost:${new URL(base).port}/next` }).catch(() => {});
    expect(hits).toEqual([]);
  });
});
