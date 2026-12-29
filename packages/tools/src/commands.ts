// Commands on a server. They run in a container of their own (`commands` in deploy/docker/compose.yaml), which holds the
// project folders and programs such as ffmpeg, but none of OpenDual's data: a command can never read a key, a chat or the
// host's token. The host reaches it over a Unix socket. What comes back is only ever shown to the model as text.
import { chmodSync, rmSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { defineTool, type Tool } from "@opendual/core/tools";
import { z } from "zod";
import { COMMAND_LIMITS, commandInput, runProgram, type CommandLimits } from "./shell.ts";

const requestSchema = z.strictObject({ command: commandInput, cwd: z.string().min(1).max(4096), internet: z.boolean() });
const answerSchema = z.object({ ok: z.boolean(), text: z.string() });
type CommandRequest = z.infer<typeof requestSchema>;

const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_ANSWER_BYTES = 256 * 1024;

async function readText(message: IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of message as AsyncIterable<Buffer>) {
    if ((bytes += chunk.length) > maxBytes) throw new Error("That is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** OpenDual's account on a server, which the project folders belong to. */
const ACCOUNT = 10001;
const NO_FOLDER = "Commands cannot reach the project folder. The owner can choose one under /srv/opendual in Settings.";

/**
 * How a command starts, as OpenDual's account. Without internet it gets a network of its own with nothing in it but itself,
 * so whatever it reads cannot leave. Root there is only that network's: the inner unshare gives the account its own number
 * back, which Chromium's sandbox needs. Programs are named in full, because bots can put their own ahead of them in PATH.
 */
export function commandLine({ command, cwd, internet }: CommandRequest): [string, string[]] {
  const start = internet ? 'exec /bin/sh -c "$1"'
    : `exec /usr/bin/unshare --user --map-root-user --net -- /bin/sh -c '/bin/ip link set lo up && exec /usr/bin/unshare --user --map-user=${ACCOUNT} --map-group=${ACCOUNT} -- /bin/sh -c "$1"' sh "$1"`;
  return ["/usr/bin/setpriv", [`--reuid=${ACCOUNT}`, `--regid=${ACCOUNT}`, "--clear-groups", "--inh-caps=-all", "--", "/bin/sh", "-c",
    `cd -- "$2" 2>/dev/null || { echo '${NO_FOLDER}'; exit 1; }; ${start}`, "sh", command, cwd]];
}

/**
 * The service inside the container. It stays root there, and commands do not: otherwise one without internet could ask this
 * service for one that has it. compose.yaml puts the socket under /root, where they cannot follow. `start` is for tests.
 */
export function serveCommands(socketPath: string, options: Partial<CommandLimits> & { start?: (request: CommandRequest) => [string, string[]] } = {}): Server {
  const limits = { ...COMMAND_LIMITS, ...options };
  const start = options.start ?? commandLine;
  const server = createServer((incoming, response) => {
    const stopped = new AbortController();
    response.once("close", () => stopped.abort()); // the host stopped waiting, so nobody needs the command any more
    void (async () => {
      const asked = requestSchema.parse(JSON.parse(await readText(incoming, MAX_REQUEST_BYTES)));
      return { ok: true, text: await runProgram(...start(asked), "/", limits, stopped.signal) };
    })().catch((error: unknown) => ({ ok: false, text: error instanceof Error ? error.message : "The command could not start." }))
      .then((answer) => { if (!response.destroyed) response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(answer)); });
  });
  // A crash leaves the socket behind, and it would stop the next start. A Windows pipe (tests) is no file.
  if (process.platform !== "win32") rmSync(socketPath, { force: true });
  server.listen(socketPath, () => { if (process.platform !== "win32") chmodSync(socketPath, 0o666); });
  return server;
}

function ask(socketPath: string, body: CommandRequest, signal: AbortSignal): Promise<z.infer<typeof answerSchema>> {
  return new Promise((resolve, reject) => {
    const outbound = request({ socketPath, path: "/", method: "POST", signal, agent: false }, (response) => {
      readText(response, MAX_ANSWER_BYTES).then((text) => resolve(answerSchema.parse(JSON.parse(text)))).catch(reject);
    });
    outbound.once("error", reject);
    outbound.end(JSON.stringify(body));
  });
}

export function serverShellTool(cwd: string, socketPath: string): Tool {
  const { timeoutMs } = COMMAND_LIMITS;
  return defineTool({
    name: "run_shell",
    description: "Run a shell command (/bin/sh, Debian Linux) in the project folder, on the owner's server. Use it to make, convert, build or check things yourself, "
      + "such as rendering a video, instead of asking the owner to run or export anything. There: ffmpeg, Python 3 with pip, Node.js with npm, git, unzip, curl, "
      + "and Chromium at /usr/bin/chromium (run it with --headless=new; it can draw WebGL with --use-angle=swiftshader --enable-unsafe-swiftshader). "
      + `A command has no internet unless you set internet to true, so set it only to install or download something. Stops after ${timeoutMs / 60_000} minutes: `
      + "start longer work in the background with nohup, write its output to a file, and check on it. Look at what you made before you say it is done.",
    actionClass: "external",
    alwaysAsk: true,
    repeatable: true,
    timeoutMs: timeoutMs + 10_000,
    input: z.object({ command: commandInput, internet: z.boolean().default(false).describe("Whether this command needs the internet") }),
    run: async ({ command, internet }, { signal }) => {
      const { ok, text } = await ask(socketPath, { command, cwd, internet }, signal).catch((cause: unknown) => {
        signal.throwIfAborted();
        throw new Error("The part of the server that runs commands did not answer. It may be starting again, so try once more in a moment.", { cause });
      });
      if (!ok) throw new Error(text);
      return text;
    },
  });
}
