// The core must run in Electron, servers and React Native: no Node-only imports in src/core.
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { expect, it } from "vitest";

it("src/core imports no Node built-in module", () => {
  const dir = new URL("../src/core/", import.meta.url);
  const builtins = new Set(builtinModules);
  for (const file of readdirSync(dir)) {
    const source = readFileSync(new URL(file, dir), "utf8");
    for (const [, spec] of source.matchAll(/from\s+["']([^"']+)["']/g)) {
      expect(spec!.startsWith("node:") || builtins.has(spec!), `${file} imports ${spec}`).toBe(false);
    }
  }
});
