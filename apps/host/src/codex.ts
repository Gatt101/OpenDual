// The owner's Codex program: finding it, checking its sign-in, listing its models, and starting it for a run.
// The run itself (Codex's app-server protocol) is the Codex runner in @opendual/core.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import type { EngineProcess } from "@opendual/core/runners/codex";
import type { CodexStatus, ModelOption } from "@opendual/protocol";

/** How to start Codex: the program, and arguments that go before Codex's own (tests run a script through node). */
export interface CodexCommand {
  file: string;
  args: string[];
}

const SECRET_ENV = /^(ANTHROPIC_|OPENAI_|CODEX_API_KEY$|COMPOSIO_API_KEY$|OPENDUAL_)/i;

/**
 * The owner's Codex: OPENDUAL_CODEX_PATH, else `codex` on PATH, else (Windows) the one inside the Codex app.
 * The path comes from the environment, never from settings, so nothing that can edit settings can choose a program.
 */
export async function findCodex(env: NodeJS.ProcessEnv = process.env): Promise<CodexCommand | undefined> {
  if (env.OPENDUAL_CODEX_PATH) return existsSync(env.OPENDUAL_CODEX_PATH) ? { file: env.OPENDUAL_CODEX_PATH, args: [] } : undefined;
  const names = process.platform === "win32" ? ["codex.exe"] : ["codex"];
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean)) {
    for (const name of names) if (existsSync(join(dir, name))) return { file: join(dir, name), args: [] };
  }
  if (process.platform === "win32") {
    const found = await output("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "(Get-AppxPackage -Name OpenAI.Codex).InstallLocation"], env, 10_000);
    const location = found.stdout.trim().split(/\r?\n/)[0];
    const file = location && join(location, "app", "resources", "codex.exe");
    if (file && existsSync(file)) return { file, args: [] };
  }
  return undefined;
}

/** The environment Codex gets: everything but API keys, so it runs on the owner's Codex sign-in. */
function codexEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && !SECRET_ENV.test(entry[0])));
}

/** A short command's output, without blocking the host. */
function output(file: string, args: string[], env: NodeJS.ProcessEnv, timeout: number): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { encoding: "utf8", timeout, windowsHide: true, env: codexEnvironment(env), maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}

/** Whether Codex is installed and signed in. Only Codex's own one-line answer is returned, never any credential. */
export async function codexStatus(command: CodexCommand | undefined, env: NodeJS.ProcessEnv = process.env): Promise<CodexStatus> {
  if (!command) return { found: false, signedIn: null };
  const result = await output(command.file, [...command.args, "login", "status"], env, 15_000);
  const line = `${result.stdout}\n${result.stderr}`.trim().split(/\r?\n/).find(Boolean) ?? "";
  return { found: true, signedIn: result.ok && /logged in/i.test(line) ? line.slice(0, 200) : null };
}

/**
 * The models the owner's plan offers, asked of their own Codex (`model/list`), for the picker in Settings. This only
 * reads Codex's catalog; it starts no turn and uses none of the plan.
 */
export async function listCodexModels(command: CodexCommand, env: NodeJS.ProcessEnv = process.env): Promise<ModelOption[]> {
  const child = spawn(command.file, [...command.args, "app-server", "--listen", "stdio://"], {
    env: codexEnvironment(env), windowsHide: true, signal: AbortSignal.timeout(20_000),
  });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  let next = 0;
  const send = (frame: object) => child.stdin.write(`${JSON.stringify(frame)}\n`);
  const request = async (method: string, params: object): Promise<unknown> => {
    const id = ++next;
    send({ id, method, params });
    for (;;) {
      const line = await lines.next();
      if (line.done) throw new Error("Codex closed before listing its models.");
      let frame: { id?: unknown; method?: string; error?: { message?: string }; result?: unknown };
      try {
        frame = JSON.parse(line.value) as typeof frame;
      } catch {
        continue;
      }
      if (frame.method) {
        if (frame.id !== undefined) send({ id: frame.id, error: { code: -32601, message: "Unavailable while listing models." } });
      } else if (frame.id === id) {
        if (frame.error) throw new Error(frame.error.message ?? "Codex could not list its models.");
        return frame.result;
      }
    }
  };
  try {
    await request("initialize", { clientInfo: { name: "opendual", title: null, version: "0.0.1" }, capabilities: null });
    send({ method: "initialized" });
    const models: ModelOption[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const result = await request("model/list", { includeHidden: false, cursor }) as {
        data?: Array<{ model?: unknown; displayName?: unknown; hidden?: unknown; isDefault?: unknown }>; nextCursor?: string | null;
      } | undefined;
      for (const model of result?.data ?? []) {
        if (typeof model.model !== "string" || model.hidden === true) continue;
        models.push({ id: model.model, name: typeof model.displayName === "string" ? model.displayName : model.model, isDefault: model.isDefault === true });
      }
      cursor = result?.nextCursor ?? null;
      if (!cursor) break;
    }
    return models;
  } finally {
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
}

/** Starts Codex's app server for one run, as the process the core Codex runner talks to. Aborting the signal kills it. */
export function startCodex(command: CodexCommand, env: NodeJS.ProcessEnv, signal: AbortSignal): EngineProcess {
  const child = spawn(command.file, [...command.args, "app-server", "--listen", "stdio://"], {
    env: codexEnvironment(env), windowsHide: true, signal,
  });
  let failure: Error | undefined;
  child.on("error", (error) => { failure = error; });
  child.stdin.on("error", () => {});
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4_000); });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const release = () => {
    lines.close();
    child.stdout.destroy();
    child.stderr.destroy();
  };
  signal.addEventListener("abort", release, { once: true });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  return {
    lines: lines[Symbol.asyncIterator](),
    write: (line) => { child.stdin.write(line); },
    error: () => failure,
    stderr: () => stderr,
    async close(graceMs) {
      child.stdin.end();
      if (graceMs > 0) await Promise.race([exited, delay(graceMs, undefined, { ref: false })]);
      signal.removeEventListener("abort", release);
      release();
      child.stdin.destroy();
      if (child.exitCode === null && child.signalCode === null) child.kill();
    },
  };
}
