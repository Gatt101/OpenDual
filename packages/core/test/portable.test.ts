// The core must run in Electron, servers and React Native: no Node-only imports in src/core.
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("packages/core imports no Node built-in module", () => {
  const dir = fileURLToPath(new URL("../src/", import.meta.url));
  const builtins = new Set(builtinModules);
  const files = readdirSync(dir, { encoding: "utf8", recursive: true }).filter((path) => path.endsWith(".ts"));
  for (const file of files) {
    const source = readFileSync(join(dir, file), "utf8");
    for (const [, spec] of source.matchAll(/from\s+["']([^"']+)["']/g)) {
      expect(spec!.startsWith("node:") || builtins.has(spec!), `${file} imports ${spec}`).toBe(false);
    }
  }
});
