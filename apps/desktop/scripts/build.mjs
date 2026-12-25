import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { build as bundle } from "esbuild";
import { build as render } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const output = resolve(process.env.OPENDUAL_BUILD_DIR ?? "dist");

await Promise.all([
  bundle({
    entryPoints: { main: "src/main/main.ts", preload: "src/preload/preload.ts", host: "src/main/host-worker.ts", companion: "src/main/companion-worker.ts", web: "src/main/web-worker.ts", "document-worker": "../../packages/tools/src/documents/worker.ts" },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    // playwright-core reads its own files at run time, so it ships whole in node_modules.
    external: ["electron", "playwright-core"],
    outExtension: { ".js": ".cjs" },
    outdir: resolve(output, "shell"),
  }),
  render({
    base: "./",
    plugins: [react(), tailwindcss()],
    // The page may load images only from its own files, so none are inlined as data: addresses.
    build: { outDir: resolve(output, "renderer"), emptyOutDir: true, assetsInlineLimit: 0 },
  }),
  import("./build-web.mjs"),
]);

mkdirSync(resolve(output, "shell"), { recursive: true });
copyFileSync(resolve("build/icon.ico"), resolve(output, "shell/icon.ico"));
