import { createRoot } from "react-dom/client";
import type { DesktopApi } from "../shared/bridge.ts";
import { App } from "./app.tsx";
import { applyTheme, readTheme } from "./theme.ts";
import "./style.css";

applyTheme(readTheme());

declare global {
  interface Window { openDual: DesktopApi }
}

const root = document.getElementById("root");
if (!root) throw new Error("The OpenDual window is missing its root.");
createRoot(root).render(<App api={window.openDual} />);
