import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { commandLine, jobsOn, lookAtJob, offlineLine, openSite, serveCommands, serverShellTool, startJob } from "../src/commands.ts";

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

let dir: string;
let socket: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "opendual-commands-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  socket = process.platform === "win32" ? `\\\\.\\pipe\\opendual-commands-${process.pid}-${Date.now()}` : join(dir, "run.sock");
});

/** The real service with Node in place of the Linux programs that start a command. */
async function serve(options: Parameters<typeof serveCommands>[1] = {}) {
  const asked: unknown[] = [];
  const server = serveCommands(socket, { start: (request) => { asked.push(request); return [process.execPath, ["-e", request.command]]; }, ...options });
  cleanup.push(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  if (!server.listening) await new Promise((resolve) => server.once("listening", resolve));
  return asked;
}
const run = (input: object, signal = new AbortController().signal) => {
  const tool = serverShellTool("/srv/opendual/films", socket);
  return tool.run(tool.input.parse(input), { signal } as Parameters<typeof tool.run>[1]);
};

it("runs a command in the other container and brings back what it printed, without internet unless asked", async () => {
  const asked = await serve();
  expect(await run({ command: "console.log('film.mp4 is ready')" })).toMatch(/film\.mp4 is ready/);
  expect(await run({ command: "console.error('broken'); process.exit(3)", internet: true })).toMatch(/3[\s\S]*broken/);
  expect(asked).toMatchObject([{ cwd: "/srv/opendual/films", internet: false }, { internet: true }]);
});

it("ends the command when the bot is stopped, and one that takes too long", async () => {
  await serve({ timeoutMs: 700 });
  const late = join(dir, "late.txt");
  const command = `setTimeout(() => require("fs").writeFileSync(${JSON.stringify(late)}, "x"), 1500)`;
  const stop = new AbortController();
  const stopped = run({ command }, stop.signal);
  setTimeout(() => stop.abort(), 200);
  await expect(stopped).rejects.toThrow();
  await expect(run({ command })).rejects.toThrow("Timed out");
  await new Promise((resolve) => setTimeout(resolve, 1_600));
  expect(existsSync(late)).toBe(false);
}, 10_000);

it("keeps a job going after its request ends, tells how it is doing and how it ended, and stops it", async () => {
  await serve();
  const { signal } = new AbortController();
  const start = (command: string) => startJob(socket, { id: randomUUID(), command, cwd: "/srv/opendual", internet: false }, signal);
  const render = await start("console.log('frame 1'); setTimeout(() => { console.error('no font'); process.exit(2); }, 900)");
  const site = await start("console.log('listening'); setInterval(() => {}, 1000)");
  await expect.poll(() => lookAtJob(socket, render, false, signal)).toMatch(/^Still running after \d+ s[\s\S]*frame 1/);
  expect((await jobsOn(socket, signal)).map(({ running }) => running)).toEqual([true, true]);
  await expect.poll(() => lookAtJob(socket, render, false, signal), { timeout: 5_000 }).toMatch(/^It has ended\. Exit code 2\nframe 1\nno font/);
  await expect.poll(() => lookAtJob(socket, site, false, signal)).toContain("listening");
  expect(await lookAtJob(socket, site, true, signal)).toMatch(/^Stopped[\s\S]*listening/);
  await expect.poll(() => jobsOn(socket, signal), { timeout: 5_000 }).toEqual([{ id: render, running: false }, { id: site, running: false }]);
  await expect(lookAtJob(socket, randomUUID(), false, signal)).rejects.toThrow("This job is gone");
});

it("passes what needs no internet on to the place without it, and finds a site there", async () => {
  const asked = await serve();
  const inner = socket;
  socket = `${socket}-2`;
  const online = await serve({ offline: inner });
  const { signal } = new AbortController();
  expect(await run({ command: "console.log('offline')" })).toContain("offline");
  expect(await run({ command: "console.log('online')", internet: true })).toContain("online");
  expect([asked, online].map((list) => list.map((item) => (item as { internet: boolean }).internet))).toEqual([[false], [true]]);
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const page = "x".repeat(300_000);
  const id = await startJob(socket, { id: randomUUID(), cwd: "/", internet: false,
    command: `require("http").createServer((q, r) => r.end("${"x".repeat(10)}".repeat(30000))).listen(${port}, () => console.log("up"))` }, signal);
  await expect.poll(() => lookAtJob(socket, id, false, signal), { timeout: 5_000 }).toContain("up");
  expect(await jobsOn(socket, signal)).toEqual([{ id, running: true }]);
  const site = await openSite(socket, port);
  site.write("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
  let got = "";
  await new Promise((resolve) => { site.on("data", (chunk) => { got += String(chunk); }).once("close", resolve); });
  expect(got.endsWith(page)).toBe(true);
  await lookAtJob(socket, id, true, signal);
  await expect.poll(() => openSite(socket, port).then(() => "open", () => "closed"), { timeout: 5_000 }).toBe("closed");
  await expect(openSite(socket, 70_000)).rejects.toThrow("Nothing answers");
}, 15_000);

it("runs only so many jobs at once", async () => {
  await serve();
  const { signal } = new AbortController();
  const start = () => startJob(socket, { id: randomUUID(), command: "setInterval(() => {}, 1000)", cwd: "/", internet: false }, signal);
  for (let count = 0; count < 6; count++) await start();
  await expect(start()).rejects.toThrow("the most at once");
});

it("says so plainly when nothing answers there", async () => {
  await expect(run({ command: "ls" })).rejects.toThrow("did not answer");
});

it("starts every command as OpenDual's account, and those without internet on a network of their own", () => {
  const command = `echo '"; rm -rf / #'`;
  const [file, args] = commandLine({ command, cwd: "/srv/opendual/my films", internet: true });
  expect(file).toBe("/usr/bin/setpriv");
  expect(args).toEqual(expect.arrayContaining(["--reuid=10001", "--regid=10001", "--clear-groups"]));
  expect(args.slice(-2)).toEqual([command, "/srv/opendual/my films"]); // handed over as they are, never part of the script
  const [starter, place] = offlineLine("/usr/bin/node", "commands.ts", "offline");
  expect([starter, place.slice(0, 5)]).toEqual([file, args.slice(0, 5)]);
  expect(place).toEqual(expect.arrayContaining(["/usr/bin/unshare", "--net"]));
  expect(place.slice(-3)).toEqual(["/usr/bin/node", "commands.ts", "offline"]);
  // A bot can put its own programs first in PATH, so one named without its folder could be a fake.
  for (const script of [args.at(-4)!, place.at(-5)!]) expect(script).not.toMatch(/(?:[;&] *|exec )(?:unshare|ip|sh) /);
});
