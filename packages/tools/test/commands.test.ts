import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { commandLine, jobsOn, lookAtJob, serveCommands, serverShellTool, startJob } from "../src/commands.ts";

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

it("starts every command as OpenDual's account, and one without internet in a network of its own", () => {
  const command = `echo '"; rm -rf / #'`;
  const [file, args] = commandLine({ command, cwd: "/srv/opendual/my films", internet: false });
  expect(file).toBe("/usr/bin/setpriv");
  expect(args).toEqual(expect.arrayContaining(["--reuid=10001", "--regid=10001", "--clear-groups"]));
  expect(args.slice(-2)).toEqual([command, "/srv/opendual/my films"]); // handed over as they are, never part of the script
  const script = args.at(-4)!;
  expect(script).toContain("/usr/bin/unshare --user --map-root-user --net");
  // A bot can put its own programs first in PATH, so one named without its folder could be a fake.
  expect(script).not.toMatch(/(?:[;&] *|exec |-c ')(?:unshare|ip|sh) /);
  expect(commandLine({ command, cwd: "/", internet: true })[1].at(-4)).not.toContain("unshare");
});
