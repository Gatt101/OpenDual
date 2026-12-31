// What `npx opendual` runs: OpenDual on this computer without the desktop app. The host has a process of its own, and its
// data is in the owner's home folder. apps/desktop/scripts/build-npm.mjs puts this in the npm package.
import { fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { homedir } from "node:os";
import { join } from "node:path";
import { stdin, stdout } from "node:process";
import { localConfig, readToken } from "@opendual/host/config";
import { hostClient } from "@opendual/host-client";
import { settingsSchema } from "@opendual/protocol";
import { DEFAULT_WEB_PORT, startWeb, type Web } from "@opendual/web";
import { commands } from "@opendual/web/command";
import { connect, hostChat } from "./host-chat.ts";
import { setup } from "./setup.ts";
import { openTerminal, terminalText } from "./terminal.ts";

const USAGE = `Usage: npx opendual [command]

  (nothing)   Start OpenDual on this computer and open it in your browser
  chat        Talk to your Dual here, while OpenDual runs in another terminal
  setup       Answer the setup questions again, while OpenDual runs
  --version   Show the version

Your chats, memory and keys are in ${join(homedir(), ".opendual")}.
`;

async function startHost(): Promise<ChildProcess> {
  const host = fork(join(__dirname, "host.cjs"), { stdio: ["ignore", "pipe", "pipe", "ipc"], execArgv: ["--disable-warning=ExperimentalWarning"] });
  let said = "";
  const ready = new Promise<void>((resolve, reject) => {
    for (const stream of [host.stdout!, host.stderr!]) stream.on("data", (chunk: Buffer) => {
      said = (said + chunk.toString()).slice(-4_000);
      if (said.includes("OpenDual host is listening")) resolve();
    });
    host.once("exit", () => reject(new Error(/EADDRINUSE|another host is running/.test(said)
      ? "OpenDual is already running on this computer. Use it in the terminal where you started it, or talk to it here with: npx opendual chat"
      : `OpenDual did not start.\n${said.trim()}`)));
  });
  await ready;
  return host;
}

function openBrowser(url: string): void {
  const [file, args] = process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] as const
    : process.platform === "darwin" ? ["open", [url]] as const : ["xdg-open", [url]] as const;
  // Without a browser here, the link in the terminal is enough.
  spawn(file, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

async function run(): Promise<void> {
  const port = Number(process.env.OPENDUAL_WEB_PORT ?? DEFAULT_WEB_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("OPENDUAL_WEB_PORT must be a TCP port.");
  stdout.write("\n  ( You )( Dual )   OpenDual\n                    One human. Two presences.\n\nStarting...\n");
  const host = await startHost();
  let web: Web | undefined;
  try {
    const person = Boolean(stdin.isTTY && stdout.isTTY);
    if (person && !(await connect().request("/v1/settings", settingsSchema)).setupDone) await setup([]);
    const { dataDir, port: hostPort } = localConfig();
    web = await startWeb({
      dataDir: join(dataDir, "web"),
      pageDir: join(__dirname, "web"),
      port,
      host: async () => hostClient(hostPort, readToken(dataDir), "OpenDual stopped. Start it again with: npx opendual"),
    });
    const { link } = web.link();
    stdout.write(`\nOpenDual runs while this window is open, and only this computer can reach it.\n`);
    if (person) openBrowser(link);
    // Whichever comes first: the owner quits, or the host stops by itself.
    await Promise.race([commands(web), once(host, "exit").then(() => { throw new Error("OpenDual stopped by itself. Start it again with: npx opendual"); })]);
  } finally {
    await web?.close();
    if (host.connected) {
      host.disconnect();
      await once(host, "exit");
    }
  }
}

async function main([verb, ...rest]: string[]): Promise<void> {
  process.env.OPENDUAL_SETUP = "npm";
  process.env.OPENDUAL_DATA_DIR ||= join(homedir(), ".opendual");
  if (verb === "--version") return console.log(process.env.OPENDUAL_VERSION);
  if (verb === "setup") return setup(rest);
  if (verb === undefined) return run();
  if (verb !== "chat" || rest.length) return console.log(USAGE);
  const terminal = openTerminal();
  try {
    console.log("OpenDual. Type a message. Ctrl+C stops a run or exits when idle.\n");
    await hostChat(terminal);
  } finally {
    terminal.close();
  }
}

main(process.argv.slice(2)).then(() => process.exit(), (error: unknown) => {
  console.error(error instanceof Error ? terminalText(error.message) : "OpenDual could not finish.");
  process.exit(1);
});
