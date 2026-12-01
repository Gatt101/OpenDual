import { execFileSync } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { prepareDataDirectory } from "../src/private-data.ts";

it("makes an existing data directory and legacy runtime files private", async () => {
  const directory = await mkdtemp(join(tmpdir(), "opendual-permissions-"));
  const notes = join(directory, "notes.md");
  try {
    await writeFile(notes, "Test note", { mode: 0o644 });
    prepareDataDirectory(directory);
    if (process.platform === "win32") {
      const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const script = `
        $ErrorActionPreference = 'Stop'
        $owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        foreach ($path in (ConvertFrom-Json $env:OPENDUAL_ACL_CHECK_TARGETS)) {
          $section = [System.Security.AccessControl.AccessControlSections]::Access
          $acl = if ([System.IO.Directory]::Exists($path)) { [System.IO.Directory]::GetAccessControl($path, $section) }
            else { [System.IO.File]::GetAccessControl($path, $section) }
          $rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
          if (-not $acl.AreAccessRulesProtected -or @($rules | Where-Object {
            $_.IdentityReference.Value -ne $owner -and $_.IdentityReference.Value -ne 'S-1-5-18'
          }).Count) { throw 'The runtime artifact has a broader ACL than expected.' }
        }
      `;
      expect(() => execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
        env: { ...process.env, OPENDUAL_ACL_CHECK_TARGETS: JSON.stringify([directory, notes]) },
        windowsHide: true, timeout: 5000,
      })).not.toThrow();
    } else {
      expect((await stat(directory)).mode & 0o777).toBe(0o700);
      expect((await stat(notes)).mode & 0o777).toBe(0o600);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 12_000);
