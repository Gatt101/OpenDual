import { execFile } from "node:child_process";

/**
 * PATH as the owner's own shell sets it. macOS starts an app from Finder with only the system folders on PATH, so programs
 * the owner installed (codex, npx, uvx) would not be found. Undefined when the shell does not answer.
 */
export function loginPath(shell = process.env.SHELL || "/bin/zsh"): Promise<string | undefined> {
  return new Promise((resolve) => {
    // Interactive, because tools such as nvm set PATH only there. Such a shell ignores SIGTERM.
    const child = execFile(shell, ["-ilc", "/usr/bin/env"], { timeout: 5_000, killSignal: "SIGKILL" },
      (_error, stdout) => resolve(/^PATH=(.+)$/m.exec(stdout)?.[1]));
    child.stdin?.end();
  });
}
