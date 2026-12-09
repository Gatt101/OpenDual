import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir, release, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, clipboard, ipcMain, Menu, nativeTheme, shell, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { idSchema } from "@opendual/protocol";
import { deviceIdSchema } from "@opendual/secure-channel";
import { z } from "zod";
import { channels, type HostStatus } from "../shared/bridge.ts";
import { webLink } from "../shared/web-link.ts";
import { Credentials } from "./credentials.ts";
import { diagnosticsReport } from "./diagnostics.ts";
import { Feed } from "./feed.ts";
import { PhoneAccess } from "./phone.ts";
import { hostService } from "./service.ts";
import { desktopSmoke } from "./smoke.ts";
import { Supervisor } from "./supervisor.ts";

const smoke = process.argv.includes("--smoke-test");
// --fresh opens a throwaway data folder, to see first-run setup without touching the real one.
const temporary = smoke || process.argv.includes("--fresh");
// Windows can keep files locked past quit, so folders a day old from earlier runs are removed here instead.
if (temporary) {
  for (const name of readdirSync(tmpdir()).filter((entry) => entry.startsWith("opendual-desktop-temp-"))) {
    const path = join(tmpdir(), name);
    try { if (Date.now() - statSync(path).mtimeMs > 86_400_000) rmSync(path, { recursive: true, force: true }); } catch { /* still in use */ }
  }
}
const smokeDir = temporary ? mkdtempSync(join(tmpdir(), "opendual-desktop-temp-")) : undefined;
if (smokeDir) app.setPath("userData", smokeDir);
app.setAppUserModelId("si.opendual.desktop");
const mainFile = join(__dirname, "../renderer/index.html");
const mainUrl = pathToFileURL(mainFile).href;

async function start() {
  await app.whenReady();
  Menu.setApplicationMenu(null);
  const window = new BrowserWindow({
    width: 1240, height: 820, minWidth: 760, minHeight: 590, show: false,
    title: "OpenDual", backgroundColor: nativeTheme.shouldUseDarkColors ? "#161614" : "#f7f6f2",
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("will-frame-navigate", (event) => event.preventDefault());
  window.webContents.on("will-redirect", (event) => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);

  const data = app.getPath("userData");
  const credentialPath = join(data, "anthropic-key.bin");
  const credentials = new Credentials({
    anthropic: credentialPath, "openai-compatible": join(data, "openai-compatible-key.bin"), composio: join(data, "composio-key.bin"),
  });
  const host = new Supervisor(join(data, "host-data"), join(__dirname, "host.cjs"), credentials, smoke);
  const phone = new PhoneAccess(join(data, "phone-access.json"), join(__dirname, "companion.cjs"), join(data, "companion-data"), host, smoke);
  const feed = new Feed(host, window.webContents);
  const service = hostService(host, credentials, (url) => shell.openExternal(url));
  const status = async (): Promise<HostStatus> => {
    const base = { version: app.getVersion(), dataFolder: data };
    try {
      await host.client();
      return { ...base, running: true };
    } catch (error) {
      return { ...base, running: false, error: error instanceof Error ? error.message : "The local host could not start." };
    }
  };
  const diagnostics = async () => {
    const current = await status();
    const settings = current.running ? await service.settings().catch(() => undefined) : undefined;
    const [credential, apps, phoneState] = await Promise.all([
      settings && settings.provider !== "codex" ? service.credential(settings.provider, settings.baseUrl).catch(() => undefined) : undefined,
      service.apps().catch(() => undefined),
      phone.state().catch(() => undefined),
    ]);
    const report = diagnosticsReport({
      version: current.version, versions: process.versions, os: `${process.platform} ${release()} ${process.arch}`, home: homedir(),
      host: current, settings, credential, apps, phone: phoneState,
    });
    clipboard.writeText(report);
    return report;
  };
  const trusted = (event: IpcMainInvokeEvent | IpcMainEvent) =>
    !window.isDestroyed() && event.sender === window.webContents
    && event.senderFrame === window.webContents.mainFrame && event.senderFrame?.url === mainUrl;
  const handlers: Record<string, (...args: unknown[]) => unknown> = {
    [channels.list]: service.list, [channels.create]: service.create,
    [channels.conversation]: service.conversation, [channels.send]: service.send,
    [channels.stop]: service.stop, [channels.decide]: service.decide,
    [channels.workspace]: service.workspace, [channels.setWorkspaceAccess]: service.setWorkspaceAccess,
    [channels.openWorkspace]: async () => {
      const { path } = await service.workspace();
      if (!path || !(await stat(path).catch(() => undefined))?.isDirectory() || await shell.openPath(path)) {
        throw new Error("The workspace folder could not be opened.");
      }
    },
    [channels.openLink]: (value) => {
      const url = webLink(value);
      if (!url) throw new Error("That link could not be opened.");
      return shell.openExternal(url).catch(() => { throw new Error("That link could not be opened."); });
    },
    [channels.settings]: service.settings, [channels.credential]: service.credential, [channels.saveSettings]: service.saveSettings,
    [channels.saveKey]: service.saveKey, [channels.models]: service.models, [channels.codexStatus]: service.codexStatus,
    [channels.apps]: service.apps, [channels.saveAppsKey]: service.saveAppsKey, [channels.searchApps]: service.searchApps,
    [channels.connectApp]: service.connectApp, [channels.disconnectApp]: service.disconnectApp,
    [channels.appTools]: service.appTools, [channels.setAppToolClass]: service.setAppToolClass,
    [channels.mcpServers]: service.mcpServers, [channels.addMcpServer]: service.addMcpServer, [channels.removeMcpServer]: service.removeMcpServer,
    [channels.watch]: (id) => feed.watch(id === null ? null : idSchema.parse(id)),
    [channels.phone]: () => phone.state(),
    [channels.setPhone]: (enabled) => phone.enable(z.boolean().parse(enabled)),
    [channels.pairPhone]: () => phone.pair(),
    [channels.revokePhone]: (deviceId) => phone.revoke(deviceIdSchema.parse(deviceId)),
    [channels.cancelPairing]: (deviceId) => phone.cancelPairing(deviceIdSchema.parse(deviceId)),
    [channels.status]: status,
    [channels.restartHost]: async () => { await host.restart().catch(() => {}); return status(); },
    [channels.openDataFolder]: async () => { if (await shell.openPath(data)) throw new Error("The data folder could not be opened."); },
    [channels.copyDiagnostics]: diagnostics,
  };
  for (const [channel, handle] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!trusted(event)) throw new Error("OpenDual rejected an untrusted request.");
      return handle(...args);
    });
  }

  let shuttingDown = false;
  const shutdown = async () => {
    feed.close();
    await phone.stop();
    await host.close();
  };
  if (!smoke) {
    app.on("second-instance", () => {
      if (window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.focus();
    });
    app.on("before-quit", (event) => {
      if (shuttingDown) return;
      event.preventDefault();
      shuttingDown = true;
      void shutdown().then(() => app.quit(), () => app.exit(1));
    });
    window.once("ready-to-show", () => window.show());
    window.on("closed", () => app.quit());
  }

  let ready: (() => void) | undefined;
  const rendererReady = new Promise<void>((resolve) => { ready = resolve; });
  ipcMain.on(channels.ready, (event) => { if (trusted(event)) ready?.(); });
  if (smoke) {
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          window.loadFile(mainFile).then(() => rendererReady),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Desktop renderer did not start.")), 15_000); }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      await desktopSmoke(service, host, credentialPath, phone);
      console.log("OpenDual desktop smoke passed.");
    } finally {
      await shutdown();
      window.destroy();
    }
    return;
  }
  void host.client().catch(() => {});
  if (phone.enabled) void phone.start().catch(() => {}); // a failure shows in Settings
  await window.loadFile(mainFile);
}

if (smoke || app.requestSingleInstanceLock()) {
  void start().then(() => {
    if (smoke) app.exit(0);
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "OpenDual could not start.");
    app.exit(1);
  });
} else {
  app.quit();
}
if (smokeDir) {
  app.on("quit", () => {
    try { rmSync(smokeDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* Chromium may still be releasing temporary files. */ }
  });
}
