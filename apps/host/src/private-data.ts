import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const runtimeFiles = new Set([
  "notes.md", "events.jsonl", "host-token",
  "host.sqlite", "host.sqlite-wal", "host.sqlite-shm", "host.sqlite-journal",
  "host-lock.sqlite", "host-lock.sqlite-wal", "host-lock.sqlite-shm", "host-lock.sqlite-journal",
]);

const windowsAclScript = `
  $ErrorActionPreference = 'Stop'
  $owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
  $system = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18')
  $section = [System.Security.AccessControl.AccessControlSections]::Access
  function Get-DataAccess($path, $directory) {
    if ($directory) { [System.IO.Directory]::GetAccessControl($path, $section) }
    else { [System.IO.File]::GetAccessControl($path, $section) }
  }
  foreach ($path in (ConvertFrom-Json $env:OPENDUAL_ACL_TARGETS)) {
    $directory = [System.IO.Directory]::Exists($path)
    $acl = Get-DataAccess $path $directory
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in $acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier])) {
      $acl.RemoveAccessRuleSpecific($rule)
    }
    $inherit = if ($directory) { 'ContainerInherit, ObjectInherit' } else { 'None' }
    foreach ($identity in @($owner, $system)) {
      $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
        $identity, 'FullControl', $inherit, 'None', 'Allow')
      $acl.AddAccessRule($rule)
    }
    if ($directory) { [System.IO.Directory]::SetAccessControl($path, $acl) }
    else { [System.IO.File]::SetAccessControl($path, $acl) }
    $verified = Get-DataAccess $path $directory
    $other = @($verified.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) |
      Where-Object { $_.IdentityReference -ne $owner -and $_.IdentityReference -ne $system })
    if (-not $verified.AreAccessRulesProtected -or $other.Count) { throw 'Access restrictions could not be verified.' }
  }
`;

/** Protect both new files and data left by older OpenDual versions before opening it. */
export function prepareDataDirectory(path: string): void {
  const directory = resolve(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  if (!info.isDirectory()) throw new Error("The OpenDual data directory must be a real directory.");

  const entries = readdirSync(directory);
  if (entries.some((name) => !runtimeFiles.has(name))) {
    throw new Error("Choose a dedicated OpenDual data directory before changing its access permissions.");
  }
  const files = entries.map((name) => join(directory, name));
  const uid = process.getuid?.();
  if (uid !== undefined && info.uid !== uid) throw new Error("The OpenDual data directory must belong to the current user.");
  for (const file of files) {
    const entry = lstatSync(file);
    if (!entry.isFile() || entry.nlink !== 1 || (uid !== undefined && entry.uid !== uid)) {
      throw new Error("OpenDual data files must be owned regular files without links.");
    }
  }

  if (process.platform === "win32") {
    const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const command = Buffer.from(windowsAclScript, "utf16le").toString("base64");
    try {
      execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", command], {
        env: { ...process.env, OPENDUAL_ACL_TARGETS: JSON.stringify([directory, ...files]) },
        windowsHide: true, timeout: 15_000, stdio: "pipe",
      });
    } catch (cause) {
      throw new Error("Could not restrict access to the OpenDual data directory.", { cause });
    }
    return;
  }

  chmodSync(directory, 0o700);
  for (const file of files) chmodSync(file, 0o600);
}
