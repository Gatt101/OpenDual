// The shell tool: one command in the workspace folder. It asks the owner every time, whatever the policy says.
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

export interface ShellOptions {
  /** Below the loop's tool timeout, so the model still gets the output so far. */
  timeoutMs?: number;
  maxOutputChars?: number;
}

export function shellTool(cwd: string, options: ShellOptions = {}): Tool {
  const timeoutMs = options.timeoutMs ?? 25_000;
  const maxOutput = options.maxOutputChars ?? 20_000;
  return defineTool({
    name: "run_shell",
    description: `Run one shell command in the owner's workspace folder (${process.platform === "win32" ? "cmd.exe" : "/bin/sh"}). `
      + `The owner approves every command. Stops after ${Math.round(timeoutMs / 1000)} s.`,
    actionClass: "external",
    alwaysAsk: true,
    input: z.object({ command: z.string().min(1).max(8000).describe("The command line to run") }),
    run: ({ command }, { signal }) => new Promise<string>((resolve, reject) => {
      signal.throwIfAborted();
      const child = spawn(command, {
        cwd, shell: true, env: childEnv(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
        // Its own process group on POSIX, so a timeout ends the commands it started too.
        detached: process.platform !== "win32",
      });
      let output = "";
      let dropped = 0;
      const collect = (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        const room = maxOutput - output.length;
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
    }),
  });
}
