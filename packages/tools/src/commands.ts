// Commands on a server. They run in a container of their own (`commands` in deploy/docker/compose.yaml), which holds the
// project folders and programs such as ffmpeg, but none of OpenDual's data: a command can never read a key, a chat or the
// host's token. The host reaches it over a Unix socket. What comes back is only ever shown to the model as text.
import { randomUUID } from "node:crypto";
import { chmodSync, rmSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { defineTool, type Tool } from "@opendual/core/tools";
import { z } from "zod";
import { COMMAND_LIMITS, commandInput, endsOf, runProgram, type CommandLimits } from "./shell.ts";

const requestSchema = z.strictObject({ command: commandInput, cwd: z.string().min(1).max(4096), internet: z.boolean() });
const answerSchema = z.object({ ok: z.boolean(), text: z.string() });
type CommandRequest = z.infer<typeof requestSchema>;

/** A command that goes on by itself, such as a long render or a server to test. The host picks its id and saves it first. */
const jobId = z.uuid();
const startSchema = requestSchema.extend({ id: jobId });
const jobSchema = z.strictObject({ id: jobId, stop: z.boolean() });
const jobsSchema = z.array(z.object({ id: jobId, running: z.boolean() }));
const JOB_LIMITS = { timeoutMs: 12 * 60 * 60_000, running: 6, kept: 50 };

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

// Programs are named in full, because bots can put their own ahead of them in PATH.
const AS_ACCOUNT = [`--reuid=${ACCOUNT}`, `--regid=${ACCOUNT}`, "--clear-groups", "--inh-caps=-all", "--"];

/** How a command starts where the service already runs as OpenDual's account. */
const plainLine = ({ command, cwd }: CommandRequest): [string, string[]] => ["/bin/sh", ["-c",
  `cd -- "$2" 2>/dev/null || { echo '${NO_FOLDER}'; exit 1; }; exec /bin/sh -c "$1"`, "sh", command, cwd]];

/** How a command with internet starts, as OpenDual's account. */
export function commandLine(asked: CommandRequest): [string, string[]] {
  const [shell, args] = plainLine(asked);
  return ["/usr/bin/setpriv", [...AS_ACCOUNT, shell, ...args]];
}

/**
 * How the place for commands without internet starts: a second one of these services, on a network with nothing in it but
 * those commands. Whatever they read cannot leave, and a site one of them serves is there for the next. Root there is only
 * that network's: the inner unshare gives the account its own number back, which Chromium's sandbox needs.
 */
export const offlineLine = (...program: string[]): [string, string[]] => ["/usr/bin/setpriv", [...AS_ACCOUNT,
  "/usr/bin/unshare", "--user", "--map-root-user", "--net", "--", "/bin/sh", "-c",
  `/bin/ip link set lo up && exec /usr/bin/unshare --user --map-user=${ACCOUNT} --map-group=${ACCOUNT} -- "$@"`, "sh", ...program]];

/** Carries a connection to a site that a command serves. Rejects when nothing answers on that port. */
export function openSite(socketPath: string, port: number): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    const outbound = request({ socketPath, method: "CONNECT", path: `localhost:${port}`, agent: false });
    outbound.once("error", reject);
    outbound.once("connect", (response, site, head) => {
      if (response.statusCode !== 200) { site.destroy(); reject(new Error("Nothing answers there.")); return; }
      if (head.length) site.unshift(head);
      resolve(site);
    });
    outbound.end();
  });
}

const dial = (port: number): Promise<Duplex> => new Promise((resolve, reject) => {
  const site = connect({ host: "localhost", port });
  site.once("error", reject);
  site.once("connect", () => resolve(site));
});

/** Joins two connections until either ends. */
export function join(one: Duplex, other: Duplex): void {
  for (const [from, to] of [[one, other], [other, one]] as const) {
    from.on("error", () => to.destroy());
    from.on("close", () => to.end(() => to.destroy())); // what is still on its way arrives first
    from.pipe(to);
  }
}

/**
 * The service inside the container. It stays root there, and commands do not: otherwise one without internet could ask this
 * service for one that has it. compose.yaml puts the socket under /root, where they cannot follow. Commands without
 * internet are passed on to the service at `offline`; that one runs what it gets as it is. `start` is for tests.
 */
export function serveCommands(socketPath: string, options: Partial<CommandLimits> & { offline?: string; start?: (request: CommandRequest) => [string, string[]] } = {}): Server {
  const { offline } = options;
  const limits = { ...COMMAND_LIMITS, ...options };
  const start = options.start ?? (offline ? commandLine : plainLine);
  const jobs = new Map<string, { output: ReturnType<typeof endsOf>; stop: AbortController; since: number; ended?: string }>();

  function begin({ id, ...asked }: z.infer<typeof startSchema>): string {
    if (jobs.has(id)) throw new Error("This job was already started.");
    if ([...jobs.values()].filter(({ ended }) => ended === undefined).length >= JOB_LIMITS.running) {
      throw new Error(`${JOB_LIMITS.running} background jobs are running already, which is the most at once. Wait for one to end, or stop one with check_job.`);
    }
    for (const [old, { ended }] of jobs) if (jobs.size >= JOB_LIMITS.kept && ended !== undefined) jobs.delete(old);
    const job = { output: endsOf(limits.maxOutputChars), stop: new AbortController(), since: Date.now(), ended: undefined as string | undefined };
    jobs.set(id, job);
    void runProgram(...start(asked), "/", { ...limits, timeoutMs: JOB_LIMITS.timeoutMs }, job.stop.signal, false, job.output)
      .catch((error: unknown) => error instanceof Error ? error.message : "The command could not start.").then((text) => { job.ended = text; });
    return "Started.";
  }

  function lookAt({ id, stop }: z.infer<typeof jobSchema>): string {
    const job = jobs.get(id);
    if (!job) throw new Error(LOST_JOB);
    if (job.ended !== undefined) return `It has ended. ${job.ended}`;
    if (stop) job.stop.abort();
    return `${stop ? "Stopped" : "Still running"} after ${Math.round((Date.now() - job.since) / 1000)} s. Output so far:\n${job.output.text() || "(no output)"}`;
  }

  const answer = async (path: string | undefined, body: unknown, signal: AbortSignal): Promise<string> => {
    if (path === "/start") {
      const job = startSchema.parse(body);
      return offline && !job.internet ? startJob(offline, job, signal) : begin(job);
    }
    if (path === "/job") {
      const { id, stop } = jobSchema.parse(body);
      return offline && !jobs.has(id) ? lookAtJob(offline, id, stop, signal) : lookAt({ id, stop });
    }
    if (path === "/jobs") {
      return JSON.stringify([...jobs].map(([id, { ended }]) => ({ id, running: ended === undefined })).concat(offline ? await jobsOn(offline, signal) : []));
    }
    const asked = requestSchema.parse(body);
    return offline && !asked.internet ? ask(offline, "/", asked, signal) : runProgram(...start(asked), "/", limits, signal);
  };
  const server = createServer((incoming, response) => {
    const stopped = new AbortController();
    response.once("close", () => stopped.abort()); // the host stopped waiting, so nobody needs the command any more
    void (async () => {
      return { ok: true, text: await answer(incoming.url, JSON.parse(await readText(incoming, MAX_REQUEST_BYTES)), stopped.signal) };
    })().catch((error: unknown) => ({ ok: false, text: error instanceof Error ? error.message : "The command could not start." }))
      .then((answer) => { if (!response.destroyed) response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(answer)); });
  });
  // A browser on its way to a site that a command serves: without internet first, then among those with it.
  server.on("connect", (incoming: IncomingMessage, client: Duplex, head: Buffer) => {
    client.on("error", () => client.destroy());
    const port = Number(/^localhost:(\d{1,5})$/.exec(incoming.url ?? "")?.[1]);
    const found = !(port > 0 && port < 65_536) ? Promise.reject(new Error("Name a port.")) : offline ? openSite(offline, port).catch(() => dial(port)) : dial(port);
    found.then((site) => {
      client.write("HTTP/1.1 200 OK\r\n\r\n");
      if (head.length) site.write(head);
      join(client, site);
    }, () => client.end("HTTP/1.1 502 Nothing there\r\n\r\n"));
  });
  server.once("close", () => { for (const { stop } of jobs.values()) stop.abort(); });
  // A crash leaves the socket behind, and it would stop the next start. A Windows pipe (tests) is no file.
  if (process.platform !== "win32") rmSync(socketPath, { force: true });
  server.listen(socketPath, () => { if (process.platform !== "win32") chmodSync(socketPath, 0o666); });
  return server;
}

/** What the service did, as text. Throws what it said when that failed. */
async function ask(socketPath: string, path: "/" | "/start" | "/job" | "/jobs", body: object, signal: AbortSignal): Promise<string> {
  const { ok, text } = await post(socketPath, path, body, signal).catch((cause: unknown) => {
    signal.throwIfAborted();
    throw new Error("The part of the server that runs commands did not answer. It may be starting again, so try once more in a moment.", { cause });
  });
  if (!ok) throw new Error(text);
  return text;
}

function post(socketPath: string, path: string, body: object, signal: AbortSignal): Promise<z.infer<typeof answerSchema>> {
  return new Promise((resolve, reject) => {
    const outbound = request({ socketPath, path, method: "POST", signal, agent: false }, (response) => {
      readText(response, MAX_ANSWER_BYTES).then((text) => resolve(answerSchema.parse(JSON.parse(text)))).catch(reject);
    });
    outbound.once("error", reject);
    outbound.end(JSON.stringify(body));
  });
}

/** What the model hears about a job the service no longer has. */
export const LOST_JOB = "This job is gone. The place where commands run was started again, which ends everything in it, or the job ended long ago.";

/** Starts a job under an id the caller made and saved, and returns that id. */
export async function startJob(socketPath: string, job: z.infer<typeof startSchema>, signal: AbortSignal): Promise<string> {
  await ask(socketPath, "/start", job, signal);
  return job.id;
}

/** Every job the service still knows, and whether it is running. */
export const jobsOn = async (socketPath: string, signal: AbortSignal): Promise<z.infer<typeof jobsSchema>> => jobsSchema.parse(JSON.parse(await ask(socketPath, "/jobs", {}, signal)));
/** How a job is going, or how it ended. */
export const lookAtJob = (socketPath: string, id: string, stop: boolean, signal: AbortSignal): Promise<string> => ask(socketPath, "/job", { id, stop }, signal);

/** Where the host remembers which chat a job belongs to. */
export interface JobBook {
  /** Throws when this run may not leave work behind. */
  add(job: { id: string; command: string }, runId: string | undefined): void;
  /** Whether the job was started by the same bot. */
  has(id: string, runId: string | undefined): boolean;
  /** The bot knows how it ended, so nobody has to be told. */
  remove(id: string): void;
}

export function checkJobTool(socketPath: string, book: JobBook): Tool {
  return defineTool({
    name: "check_job",
    description: "See how a background job from run_shell is doing, with its latest output, or stop it. You are told in the chat when a job ends, so do not check over and over.",
    actionClass: "read",
    repeatable: true,
    input: z.object({ job: jobId.describe("The job's id, as run_shell gave it"), stop: z.boolean().default(false).describe("End the job now") }),
    run: async ({ job, stop }, { signal, runId }) => {
      if (!book.has(job, runId)) throw new Error("You have no such job. It may have ended already, and then the chat says how.");
      const text = await lookAtJob(socketPath, job, stop, signal).catch((error: unknown) => {
        if (error instanceof Error && error.message === LOST_JOB) return LOST_JOB;
        throw error;
      });
      if (!text.startsWith("Still running")) book.remove(job);
      return text;
    },
  });
}

export function serverShellTool(cwd: string, socketPath: string, book?: JobBook): Tool {
  const { timeoutMs } = COMMAND_LIMITS;
  return defineTool({
    name: "run_shell",
    description: "Run a shell command (/bin/sh, Debian Linux) in the project folder, on the owner's server. Use it to make, convert, build or check things yourself, "
      + "such as rendering a video, instead of asking the owner to run or export anything. There: ffmpeg, Python 3 with pip, Node.js with npm, git, unzip, curl, "
      + "and Chromium at /usr/bin/chromium (run it with --headless=new; it can draw WebGL with --use-angle=swiftshader --enable-unsafe-swiftshader). "
      + `A command has no internet unless you set internet to true, so set it only to install or download something. Stops after ${timeoutMs / 60_000} minutes. `
      + (book ? "For longer work, such as a long render, set background to true: it goes on after your reply, and you get a message in this chat when it ends. Tell the owner it is under way and end your reply; do not wait for it. " : "")
      + "Look at what you made before you say it is done: read_file shows you a picture, and ffmpeg can take one out of a video.",
    actionClass: "external",
    alwaysAsk: true,
    repeatable: true,
    timeoutMs: timeoutMs + 10_000,
    input: z.object({ command: commandInput, internet: z.boolean().default(false).describe("Whether this command needs the internet"),
      ...(book && { background: z.boolean().default(false).describe("Return at once and let the command go on, for up to 12 hours") }) }),
    run: async (input, { signal, runId }) => {
      const { command, internet } = input;
      if (book && "background" in input && input.background) {
        const id = randomUUID();
        book.add({ id, command }, runId);
        try {
          await startJob(socketPath, { id, command, cwd, internet }, signal);
        } catch (error) {
          book.remove(id);
          throw error;
        }
        return `Started in the background as job ${id}. You get a message in this chat when it ends.`;
      }
      return ask(socketPath, "/", { command, cwd, internet }, signal);
    },
  });
}
