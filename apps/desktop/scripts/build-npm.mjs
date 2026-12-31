// Makes the `opendual` npm package in dist/npm: the host, the browser page and the terminal, for `npx opendual`.
// One file each, since Node does not run TypeScript inside node_modules. Publish it with: npm publish dist/npm
import { copyFileSync, cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";
import "./build-web.mjs";

const { version, dependencies } = JSON.parse(readFileSync("package.json", "utf8"));
const output = resolve("dist/npm");
rmSync(output, { recursive: true, force: true });
await build({
  entryPoints: { start: "../cli/src/start.ts", host: "../host/src/main.ts", "document-worker": "../../packages/tools/src/documents/worker.ts" },
  bundle: true,
  platform: "node",
  // CommonJS, as in the desktop app: reading documents then looks for its worker beside itself.
  format: "cjs",
  target: "node24",
  external: ["playwright-core"],
  define: { "process.env.OPENDUAL_VERSION": JSON.stringify(version) },
  logOverride: { "empty-import-meta": "silent" },
  outExtension: { ".js": ".cjs" },
  outdir: resolve(output, "dist"),
});
cpSync(resolve(process.env.OPENDUAL_BUILD_DIR ?? "dist", "web"), resolve(output, "dist/web"), { recursive: true });
// Older versions of Node cannot read the files above, so this one says it in words they know.
writeFileSync(resolve(output, "opendual.cjs"), `#!/usr/bin/env node
if (parseInt(process.versions.node, 10) < 24) {
  console.error("OpenDual needs Node.js 24 or newer. This is " + process.versions.node + ". Get it at https://nodejs.org");
  process.exit(1);
}
// Node says on every start that its SQLite is new. That means nothing to the owner.
process.removeAllListeners("warning");
require("./dist/start.cjs");
`);
writeFileSync(resolve(output, "package.json"), `${JSON.stringify({
  name: "opendual",
  version,
  description: "Your own AI Dual. It works, remembers and follows up for you, on your computer.",
  license: "Apache-2.0",
  homepage: "https://opendual.app",
  repository: { type: "git", url: "git+https://github.com/Gatt101/OpenDual.git" },
  bin: { opendual: "opendual.cjs" },
  files: ["opendual.cjs", "dist"],
  engines: { node: ">=24" },
  dependencies,
}, null, 2)}\n`);
copyFileSync("../../LICENSE", resolve(output, "LICENSE"));
copyFileSync("../../docs/npm.md", resolve(output, "README.md"));
