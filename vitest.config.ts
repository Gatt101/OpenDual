import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, ".claude/worktrees/**"],
    setupFiles: ["./apps/host/test/stub-windows-acl.ts"],
    // Many tests start programs of their own (node, shells, PowerShell). With a worker on every core those programs
    // wait for a turn long enough to miss real time limits. Half the cores takes about as long and leaves them room.
    maxWorkers: "50%",
    // GitHub's Windows computers, which build the releases, take over 5 seconds for tests that take 1 elsewhere.
    testTimeout: 30_000,
    hookTimeout: 30_000, // closing a real browser counts here
  },
});
