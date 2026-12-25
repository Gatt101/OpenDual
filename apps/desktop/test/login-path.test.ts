import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loginPath } from "../src/main/login-path.ts";

it.skipIf(process.platform === "win32")("reads PATH from the owner's shell, past what its startup files print", async () => {
  const folder = mkdtempSync(join(tmpdir(), "opendual-login-path-"));
  try {
    const shell = join(folder, "shell");
    writeFileSync(shell, '#!/bin/sh\necho "Welcome back"\nexport PATH="/owner/bin:/usr/bin:/bin"\nexec /bin/sh -c "$2"\n');
    chmodSync(shell, 0o755);
    expect(await loginPath(shell)).toBe("/owner/bin:/usr/bin:/bin");
    expect(await loginPath(join(folder, "missing"))).toBeUndefined();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
