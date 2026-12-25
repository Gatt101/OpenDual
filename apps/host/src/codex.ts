// The owner's Codex program: finding it, checking its sign-in, listing its models, and starting it as a model.
// The model calls themselves (Codex's app-server protocol) are the Codex provider in @opendual/core.
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rm, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import type { CodexEngine, EngineProcess } from "@opendual/core/providers/codex";
import { ProviderError } from "@opendual/core/types";
import type { CodexStatus, ModelOption, ServiceUsage } from "@opendual/protocol";
import { z } from "zod";

/** How to start Codex: the program, and arguments that go before Codex's own (tests run a script through node). */
export interface CodexCommand {
  file: string;
  args: string[];
}

/** Keys, and Codex settings from the terminal, which could bring a sign-in of their own. */
const SECRET_ENV = /^(ANTHROPIC_|OPENAI_|CODEX_|COMPOSIO_API_KEY$|OPENDUAL_)/i;

/**
 * The owner's Codex: OPENDUAL_CODEX_PATH, else `codex` on PATH, else (Windows and macOS) the one inside OpenAI's app.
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
  if (process.platform === "darwin") {
    const file = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
    if (existsSync(file)) return { file, args: [] };
  }
  return undefined;
}

/** The environment Codex gets: everything but API keys, so it runs on the owner's ChatGPT sign-in in CODEX_HOME. */
function codexEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && (entry[0] === "CODEX_HOME" || !SECRET_ENV.test(entry[0]))));
}

/** A short command's output, without blocking the host. */
function output(file: string, args: string[], env: NodeJS.ProcessEnv, timeout: number, maxBuffer = 64 * 1024, signal?: AbortSignal): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { encoding: "utf8", timeout, windowsHide: true, env: codexEnvironment(env), maxBuffer, signal }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}

interface AppFrame { id?: unknown; method?: string; params?: Record<string, unknown>; error?: { message?: string }; result?: unknown }

/** A short-lived Codex app server for questions about the owner's account. It starts no turn and uses none of the plan. */
async function appServer(command: CodexCommand, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const child = spawn(command.file, [...command.args, "app-server", "--listen", "stdio://"], { env: codexEnvironment(env), windowsHide: true, signal });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  let last = 0;
  const send = (frame: object) => child.stdin.write(`${JSON.stringify(frame)}\n`);
  async function next(wanted: (frame: AppFrame) => boolean): Promise<AppFrame> {
    for (;;) {
      const line = await lines.next();
      if (line.done) throw new Error("Codex closed before it answered.");
      let frame: AppFrame | null;
      try {
        frame = JSON.parse(line.value) as AppFrame | null;
      } catch {
        continue;
      }
      if (!frame || typeof frame !== "object") continue;
      if (frame.method && frame.id !== undefined) send({ id: frame.id, error: { code: -32601, message: "Not available in OpenDual." } });
      else if (wanted(frame)) return frame;
    }
  }
  const server = {
    async request(method: string, params: object): Promise<unknown> {
      const id = ++last;
      send({ id, method, params });
      const frame = await next((item) => !item.method && item.id === id);
      if (frame.error) throw new Error(frame.error.message ?? "Codex refused the request.");
      return frame.result;
    },
    /** The next notification of this kind. */
    async notified(method: string, wanted: (params: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
      return (await next((item) => item.method === method && wanted(item.params ?? {}))).params ?? {};
    },
    close() {
      child.stdin.end();
      if (child.exitCode === null) child.kill();
    },
  };
  try {
    await server.request("initialize", { clientInfo: { name: "opendual", title: null, version: "0.0.1" }, capabilities: null });
    send({ method: "initialized" });
    return server;
  } catch (error) {
    server.close();
    throw error;
  }
}

/** The ChatGPT account Codex is signed in to, as "email · Plus plan", or null. An API key saved in Codex is not a ChatGPT plan. */
async function chatGptAccount(command: CodexCommand, env: NodeJS.ProcessEnv): Promise<string | null> {
  const server = await appServer(command, env, AbortSignal.timeout(20_000));
  try {
    const { account } = await server.request("account/read", {}) as { account?: { type?: string; email?: string | null; planType?: string | null } | null };
    if (account?.type !== "chatgpt") return null;
    const plan = account.planType && account.planType !== "unknown" ? ` · ${account.planType[0]!.toUpperCase()}${account.planType.slice(1)} plan` : "";
    return `${account.email ?? "ChatGPT"}${plan}`.slice(0, 200);
  } finally {
    server.close();
  }
}

const limitSchema = z.object({ usedPercent: z.number(), windowDurationMins: z.int().positive().nullish(), resetsAt: z.number().nullish() }).nullish();
const limitsSchema = z.object({ rateLimits: z.object({
  primary: limitSchema, secondary: limitSchema, credits: z.object({ hasCredits: z.boolean(), unlimited: z.boolean(), balance: z.string().nullish() }).nullish(),
}) });

/** How much of the owner's ChatGPT plan is used, as Codex reports it. Every app on the plan counts, not only OpenDual. */
export async function chatGptLimits(command: CodexCommand, env: NodeJS.ProcessEnv): Promise<Pick<ServiceUsage, "limits" | "amounts">> {
  const server = await appServer(command, env, AbortSignal.timeout(15_000));
  try {
    const { primary, secondary, credits } = limitsSchema.parse(await server.request("account/rateLimits/read", {})).rateLimits;
    const balance = Number(credits?.balance ?? NaN);
    return {
      limits: [primary, secondary].flatMap((limit) => limit ? [{
        minutes: limit.windowDurationMins ?? null, usedPercent: Math.min(100, Math.max(0, limit.usedPercent)),
        resetsAt: limit.resetsAt ? Math.round(limit.resetsAt * 1_000) : null,
      }] : []),
      amounts: credits?.unlimited ? [{ label: "Extra credits", value: "Unlimited" }]
        : credits?.hasCredits && Number.isFinite(balance) ? [{ label: "Extra credits", value: balance.toLocaleString("en", { maximumFractionDigits: 2 }) }] : [],
    };
  } finally {
    server.close();
  }
}

/** Whether a sign-in is kept in this folder. Enough to list ChatGPT as a choice, without starting Codex to ask it. */
export const chatGptSaved = (home: string): boolean => existsSync(join(home, "auth.json"));

const SIGN_IN_MS = 10 * 60_000;

/**
 * The owner's ChatGPT sign-in, done by their own Codex: it makes OpenAI's sign-in page, receives the answer and keeps
 * the sign-in in OpenDual's own folder. OpenDual only opens the page and learns whether it worked. With `device`, the
 * owner's browser is on another computer: OpenAI's page takes a code there instead of answering to this one.
 */
export function chatGptSignIn(find: () => Promise<CodexCommand | undefined>, env: NodeJS.ProcessEnv, changed: () => void, device = false) {
  let current: AbortController | undefined;
  let code: string | undefined;
  let problem: string | null = null;
  /** Ends a sign-in still open. Codex may have just finished it unseen, so running processes are renewed all the same. */
  const stop = () => {
    if (!current) return;
    current.abort();
    current = undefined;
    changed();
  };
  return {
    async status(): Promise<CodexStatus> {
      if (current) return { found: true, signedIn: null, signingIn: true, problem: null, code };
      const command = await find();
      // Offline, Codex cannot say who is signed in. That is not the same as nobody.
      let failed: string | null = null;
      const account = command ? await chatGptAccount(command, env).catch(() => {
        failed = "Could not check ChatGPT. Check your internet connection, then open this page again.";
        return null;
      }) : null;
      return { found: Boolean(command), signedIn: account, signingIn: Boolean(current), problem: problem ?? failed };
    },
    /** Starts a sign-in, in place of one still open, and returns the page to show the owner. */
    async start(): Promise<string> {
      stop();
      const mine = current = new AbortController();
      problem = null;
      code = undefined;
      const late = AbortSignal.timeout(SIGN_IN_MS);
      const end = (failure: string | null) => {
        if (current !== mine) return;
        current = undefined;
        problem = failure;
      };
      let server: Awaited<ReturnType<typeof appServer>> | undefined;
      try {
        const command = await find();
        if (!command) throw new Error("Codex was not found.");
        server = await appServer(command, env, AbortSignal.any([mine.signal, late]));
        const { loginId, userCode, ...page } = await server.request("account/login/start", { type: device ? "chatgptDeviceCode" : "chatgpt" }) as
          { loginId?: string; authUrl?: string; verificationUrl?: string; userCode?: string };
        const authUrl = device ? userCode && page.verificationUrl : page.authUrl;
        if (current === mine) code = userCode;
        if (!authUrl) throw new Error("Codex did not open a sign-in page. Update Codex, then try again.");
        void server.notified("account/login/completed", (params) => params.loginId === loginId).then((result) => {
          if (result.success) changed();
          end(result.success ? null : `ChatGPT was not connected: ${String(result.error ?? "the sign-in did not finish")}`.slice(0, 300));
        }, () => end(late.aborted ? "The sign-in took too long. Try again." : "Codex stopped before the sign-in finished. Try again.")).finally(() => server?.close());
        return authUrl;
      } catch (error) {
        server?.close();
        end(null);
        throw error;
      }
    },
    cancel(): void {
      stop();
      problem = null;
    },
    /** Forgets OpenDual's sign-in. One kept by Codex elsewhere on this computer is another sign-in, and stays. */
    async disconnect(): Promise<void> {
      stop();
      problem = null;
      const command = await find();
      if (!command) throw new Error("Codex was not found.");
      const server = await appServer(command, env, AbortSignal.timeout(20_000));
      try {
        await server.request("account/logout", {});
      } finally {
        server.close();
        changed();
      }
    },
  };
}

/** The models the owner's plan offers, asked of their own Codex, for the picker in Settings. */
export async function listCodexModels(command: CodexCommand, env: NodeJS.ProcessEnv = process.env): Promise<ModelOption[]> {
  const server = await appServer(command, env, AbortSignal.timeout(20_000));
  try {
    const models: ModelOption[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const result = await server.request("model/list", { includeHidden: false, cursor }) as {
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
    server.close();
  }
}

/**
 * Codex's own model list without its script runner, helper agents and file editor, which its models bring along
 * whatever the settings say. Without them a model calls OpenDual's tools directly. Reads Codex's local list only.
 */
async function bareModels(command: CodexCommand, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<string> {
  const listed = await output(command.file, [...command.args, "debug", "models"], env, 15_000, 16 * 1024 * 1024, signal);
  signal.throwIfAborted();
  if (!listed.ok) throw new Error("Codex did not list its models. Try again, and update Codex if this keeps happening.");
  try {
    const { models } = JSON.parse(listed.stdout) as { models: object[] };
    return JSON.stringify({ models: models.map((model) => ({
      ...model, tool_mode: null, multi_agent_version: null, multi_agent_reasoning_effort: null, experimental_supported_tools: [],
      apply_patch_tool_type: null, supports_search_tool: false, shell_type: "disabled",
    })) });
  } catch {
    throw new ProviderError("This version of Codex can't be used here. Update Codex, then try again.", false);
  }
}

/** The owner's Codex as the process the core Codex provider talks to. `close` removes the folder it was pointed at. */
export function codexEngine(find: () => Promise<CodexCommand | undefined>, env: NodeJS.ProcessEnv): CodexEngine & { close(): void } {
  const scratch = mkdtempSync(join(tmpdir(), "opendual-codex-"));
  return {
    scratch,
    close() {
      try {
        rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
      } catch { /* Codex may still hold it for a moment; it is an empty folder and a model list in the system's temp */ }
    },
    async start(signal) {
      const command = await find();
      if (!command) throw new ProviderError("Codex was not found. Install the Codex app, then connect ChatGPT in Settings, Model.", false);
      const file = join(scratch, `${randomUUID()}.json`);
      writeFileSync(file, await bareModels(command, env, signal));
      // A megabyte for each process, so it goes when the process does. `close` removes what could not go yet.
      signal.addEventListener("abort", () => rm(file, { force: true }, () => {}), { once: true });
      return startCodex(command, ["-c", `model_catalog_json=${JSON.stringify(file)}`], env, signal);
    },
  };
}

function startCodex(command: CodexCommand, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal): EngineProcess {
  const child = spawn(command.file, [...command.args, ...args, "app-server", "--listen", "stdio://"], {
    env: codexEnvironment(env), windowsHide: true, signal,
  });
  let failure: Error | undefined;
  let stderr = "";
  child.on("error", (error) => { failure ??= error; });
  child.on("exit", () => { failure ??= new Error(stderr.trim().split(/\r?\n/).at(-1) || "Codex disconnected."); });
  child.stdin.on("error", () => {});
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4_000); });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  signal.addEventListener("abort", () => {
    lines.close();
    child.stdout.destroy();
    child.stderr.destroy();
  }, { once: true });
  return {
    lines: lines[Symbol.asyncIterator](),
    write: (line) => { child.stdin.write(line); },
    error: () => failure,
    stderr: () => stderr,
  };
}
