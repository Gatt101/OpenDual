// The shell tool: one command in the workspace folder. On the owner's own computer it runs as the owner. On a server it
// runs in a container of its own, without OpenDual's keys (see commands.ts).
import { spawn, type ChildProcess } from "node:child_process";
import { defineTool, type Tool } from "@opendual/core/tools";
import { z } from "zod";

// ponytail: a name filter, not a vault. Secrets under other names still reach child processes.
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|SESSION|AUTH|_PAT$|DATABASE_URL|_DSN$|^OPENDUAL_/i;

/** The host's environment without anything that looks like a secret, plus what the owner configured. */
export function childEnv(extra: Record<string, string> = {}): Record<string, string> {
  const inherited = Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !SECRET_NAME.test(entry[0]));
  return { ...Object.fromEntries(inherited), ...extra };
}

/** Ends a child and everything it started. */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    // ponytail: taskkill finds children through a living parent only, so a command that backgrounds something and
    // exits leaves it running. A Job object would catch those; Node has no API for one.
    if (child.exitCode !== null || child.signalCode !== null) return;
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill());
    return;
  }
  // The whole group, even after its leader exited, so backgrounded commands end too.
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

export interface CommandLimits {
  timeoutMs: number;
  maxOutputChars: number;
}

/** Runs a program to its end and returns its exit code and output. Stopping it ends everything it started. */
export function runProgram(file: string, args: readonly string[], cwd: string, { timeoutMs, maxOutputChars }: CommandLimits, signal: AbortSignal, shell = false): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(file, args, {
      cwd, shell, env: childEnv(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      // Its own process group on POSIX, so a timeout ends the commands it started too.
      detached: process.platform !== "win32",
    });
    let output = "";
    let dropped = 0;
    const collect = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      const room = maxOutputChars - output.length;
      output += text.slice(0, Math.max(0, room));
      dropped += Math.max(0, text.length - Math.max(0, room));
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const shown = () => (output || "(no output)") + (dropped ? `\n[cut: ${dropped} more characters]` : "");

    let ended = "";
    const stop = (why: string) => {
      ended ||= why;
      killTree(child);
    };
    const timer = setTimeout(() => stop(`Timed out after ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
    const onAbort = () => stop("Stopped");
    signal.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    child.on("error", (error) => {
      cleanup();
      reject(error);
    });
    // A command that backgrounds something can exit while its child keeps the output pipes open; stop waiting soon after.
    child.on("exit", () => {
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, 500).unref();
    });
    child.on("close", (code, killedBy) => {
      cleanup();
      if (ended) reject(new Error(`${ended}. Output so far:\n${shown()}`));
      else resolve(`Exit code ${code ?? killedBy}\n${shown()}`);
    });
  });
}

export const COMMAND_LIMITS: CommandLimits = { timeoutMs: 10 * 60_000, maxOutputChars: 20_000 };
export const commandInput = z.string().min(1).max(8000).describe("The command line to run");

export function shellTool(cwd: string, options: Partial<CommandLimits> = {}): Tool {
  const limits = { ...COMMAND_LIMITS, ...options };
  return defineTool({
    name: "run_shell",
    description: `Run one shell command in the owner's workspace folder (${process.platform === "win32" ? "cmd.exe" : "/bin/sh"}). `
      + `Stops after ${Math.round(limits.timeoutMs / 1000)} s.`,
    actionClass: "external",
    alwaysAsk: true,
    repeatable: true,
    timeoutMs: limits.timeoutMs + 10_000,
    input: z.object({ command: commandInput }),
    run: ({ command }, { signal }) => runProgram(command, [], cwd, limits, signal, true),
  });
}
