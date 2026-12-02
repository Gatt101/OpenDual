// These packages run in Electron, servers and React Native (the phone app): no Node-only imports.
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const builtins = new Set(builtinModules);

it.each(["core", "protocol", "secure-channel", "conversation", "companion-client"])("packages/%s imports no Node built-in module", (name) => {
  const dir = fileURLToPath(new URL(`../../${name}/src/`, import.meta.url));
  const files = readdirSync(dir, { encoding: "utf8", recursive: true }).filter((path) => path.endsWith(".ts"));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const source = readFileSync(join(dir, file), "utf8");
    for (const [, spec] of source.matchAll(/from\s+["']([^"']+)["']/g)) {
      expect(spec!.startsWith("node:") || builtins.has(spec!), `${name}/${file} imports ${spec}`).toBe(false);
    }
  }
});
