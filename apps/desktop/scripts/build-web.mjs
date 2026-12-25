// The same screens as a page for a browser tab, which apps/web serves.
import { resolve } from "node:path";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

await build({
  plugins: [react(), tailwindcss()],
  logLevel: "warn",
  build: { outDir: resolve(process.env.OPENDUAL_BUILD_DIR ?? "dist", "web"), emptyOutDir: true, assetsInlineLimit: 0, rolldownOptions: { input: "web.html" } },
});
