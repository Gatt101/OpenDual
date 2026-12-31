import { createWriteStream, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import { homedir, release, tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, screen, shell, Tray, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { idSchema } from "@opendual/protocol";
import { z } from "zod";
import { channels, type HostStatus } from "../shared/bridge.ts";
import { webLink } from "@opendual/protocol/web-link";
import { chatFileName, chatMarkdown } from "../shared/export-chat.ts";
import { Credentials } from "./credentials.ts";
import { diagnosticsReport } from "../shared/diagnostics.ts";
import { Feed } from "./feed.ts";
import { loginPath } from "./login-path.ts";
import { checkKeyFile, RemoteHost } from "./remote.ts";
import { keepsRunning } from "./background.ts";
import { BrowserAccess } from "./browsers.ts";
import { PhoneAccess } from "./phone.ts";
import { TailnetAddress } from "./tailnet.ts";
import { linkedFile, withUnpackedZip } from "@opendual/host-client/owner-service";
import { attachmentDocumentKind, documentText } from "@opendual/tools/documents";
import { hostService } from "./service.ts";
import { desktopSmoke } from "./smoke.ts";
import { Supervisor } from "./supervisor.ts";
import { desktopUpdater } from "./update.ts";

// The development watcher asks Electron to quit cleanly before replacing its build.
if (process.env.OPENDUAL_DEV_RESTART === "1") {
  process.on("message", (message: unknown) => { if (message === "opendual:dev-quit") app.quit(); });
}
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

const newsSchema = z.strictObject({ title: z.string().max(200), body: z.string().max(1_000), counterpartId: idSchema, conversationId: idSchema });

/** How the computer starts the app at sign-in: by the clock, without its window. */
const BACKGROUND = "--background";

/** The window buttons sit on the page's own bar, so only their symbols need a colour. */
const windowButtons = () => ({ color: "#00000000", symbolColor: nativeTheme.shouldUseDarkColors ? "#f2e5cc" : "#242328", height: 39 });

async function start() {
  // Started from a terminal, the app already has the owner's PATH.
  const path = process.platform === "darwin" && !process.env.TERM ? loginPath() : undefined;
  await app.whenReady();
  // On macOS the menu is what makes Cmd+C, Cmd+V, Cmd+Z and Cmd+Q work.
  Menu.setApplicationMenu(process.platform === "darwin" ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]) : null);
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.min(1366, workArea.width);
  const height = Math.min(820, workArea.height);
  const window = new BrowserWindow({
    width, height, minWidth: Math.min(760, workArea.width), minHeight: Math.min(590, workArea.height), show: false,
    title: "OpenDual", icon: join(__dirname, "icon.ico"),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#121214" : "#f7f5f1",
    titleBarStyle: "hidden", titleBarOverlay: windowButtons(),
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      // The page looks for news every few seconds. Slowed down while hidden, it would tell the owner up to a minute late.
      backgroundThrottling: false,
    },
  });
  if (process.platform !== "darwin") nativeTheme.on("updated", () => { if (!window.isDestroyed()) window.setTitleBarOverlay(windowButtons()); });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("will-frame-navigate", (event) => event.preventDefault());
  window.webContents.on("will-redirect", (event) => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);

  // Set before the host starts, which passes it on to Codex and MCP servers.
  const ownerPath = await path;
  if (ownerPath) process.env.PATH = ownerPath;
  const data = app.getPath("userData");
  const credentialPath = join(data, "anthropic-key.bin");
  const credentials = new Credentials({
    anthropic: credentialPath, "openai-compatible": join(data, "openai-compatible-key.bin"), composio: join(data, "composio-key.bin"),
  });
  const remote = new RemoteHost(join(data, "remote-host.json"), join(data, "remote-host-token.bin"));
  if (!smoke) await remote.load();
  const host = new Supervisor(join(data, "host-data"), join(__dirname, "host.cjs"), credentials, smoke, remote);
  const phone = new PhoneAccess({
    name: "Phone access", settingsPath: join(data, "phone-access.json"), worker: join(__dirname, "companion.cjs"), workerDir: join(data, "companion-data"), host, smoke,
  });
  // Only what the Dual may tell the owner: no device names, addresses or ids.
  host.phone = async () => {
    const { enabled, running, devices } = await phone.state();
    return { enabled, running, paired: devices.filter((device) => device.status === "paired").length };
  };
  const feed = new Feed(host, window.webContents);
  const service = hostService(host, credentials, (url) => shell.openExternal(url), phone, app.isPackaged && process.platform === "win32"
    ? desktopUpdater({ version: app.getVersion(), folder: join(data, "update"), quit: () => app.quit() })
    : { version: app.getVersion(), manual: "git pull, then build the app again" });
  const browsers = new BrowserAccess({
    name: "Browser access", settingsPath: join(data, "browser-access.json"), worker: join(__dirname, "web.cjs"), workerDir: join(data, "web-data"), host, smoke,
  }, service.own, smoke ? undefined : new TailnetAddress());
  const status = async (): Promise<HostStatus> => {
    const base = { version: app.getVersion(), dataFolder: data };
    try {
      await host.client();
      return { ...base, running: true };
    } catch (error) {
      return { ...base, running: false, error: error instanceof Error ? error.message : "It could not start." };
    }
  };
  const diagnostics = async () => {
    const current = await status();
    const settings = current.running ? await service.settings().catch(() => undefined) : undefined;
    const [credential, apps, phoneState] = await Promise.all([
      settings && settings.provider !== "codex" ? service.credential(settings.provider, settings.baseUrl).catch(() => undefined) : undefined,
      service.apps().catch(() => undefined),
      service.phone().catch(() => undefined),
    ]);
    const text = diagnosticsReport({
      version: app.getVersion(), runtime: `Electron ${process.versions.electron} · Chrome ${process.versions.chrome} · Node ${process.versions.node}`, os: `${process.platform} ${release()} ${process.arch}`, home: homedir(),
      host: current, settings, credential, apps, phone: phoneState,
    });
    clipboard.writeText(text);
    return { text, copied: true };
  };
  const trusted = (event: IpcMainInvokeEvent | IpcMainEvent) =>
    !window.isDestroyed() && event.sender === window.webContents
    && event.senderFrame === window.webContents.mainFrame && event.senderFrame?.url === mainUrl;
  const bringForward = () => {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  /** The latest notification of each chat. The system drops one that nothing here holds on to, and its click with it. */
  const shown = new Map<string, Notification>();
  /** The host the page was loaded for. While another one is being connected, what the page calls news may be that one's old work. */
  let pageHost = host.servers.active;
  const notify = (value: unknown) => {
    const { title, body, ...chat } = newsSchema.parse(value);
    if (smoke || window.isFocused() || host.servers.active !== pageHost) return;
    shown.get(chat.conversationId)?.close();
    const notification = new Notification({ title, body });
    notification.on("click", () => {
      if (window.isDestroyed()) return;
      bringForward();
      window.webContents.send(channels.openChat, chat);
    });
    shown.set(chat.conversationId, notification);
    notification.show(); // where the system does not allow it, nothing shows: the Inbox still has it
  };
  // Every list on screen came from the other host: reload the page once the switch is done.
  const switched = <A extends unknown[], R>(change: (...args: A) => Promise<R>) => async (...args: A) => {
    const before = host.servers.active;
    const result = await change(...args);
    if (host.servers.active === before) return result; // the same host as before: nothing on screen is stale
    for (const notification of shown.values()) notification.close(); // their chats are not on this host
    shown.clear();
    setTimeout(() => {
      if (window.isDestroyed()) return;
      pageHost = host.servers.active;
      window.webContents.reload();
    }, 150);
    return result;
  };
  /** Only an installed app has a place of its own to start from. */
  const startsAtLogin = () => app.isPackaged && process.platform !== "linux" ? app.getLoginItemSettings({ args: [BACKGROUND] }).openAtLogin : null;
  const handlers: Record<string, (...args: unknown[]) => unknown> = {
    [channels.list]: service.list, [channels.searchChats]: service.searchChats, [channels.create]: service.create,
    [channels.answerAlert]: service.answerAlert, [channels.proactive]: service.proactive, [channels.setProactive]: service.setProactive, [channels.declineProactive]: service.declineProactive,
    [channels.startsAtLogin]: startsAtLogin,
    [channels.setStartsAtLogin]: (on: unknown) => {
      if (startsAtLogin() !== null) app.setLoginItemSettings({ openAtLogin: z.boolean().parse(on), args: [BACKGROUND] });
      return startsAtLogin();
    },
    [channels.appRoutines]: service.appRoutines, [channels.createAppRoutine]: service.createAppRoutine,
    [channels.enableAppRoutine]: service.enableAppRoutine,
    [channels.routines]: service.routines, [channels.schedule]: service.schedule, [channels.enableRoutine]: service.enableRoutine,
    [channels.updateRoutine]: service.updateRoutine, [channels.runRoutine]: service.runRoutine, [channels.deleteRoutine]: service.deleteRoutine,
    [channels.conversation]: service.conversation, [channels.send]: (id, text, attachments) => service.send(id, text, attachments),
    [channels.stop]: service.stop, [channels.decide]: service.decide,
    [channels.workspace]: service.workspace,
    [channels.counterparts]: service.counterparts, [channels.templates]: service.templates,
    [channels.dual]: service.dual, [channels.professions]: service.professions, [channels.setUpDual]: service.setUpDual, [channels.saveDual]: service.saveDual,
    [channels.inbox]: service.inbox, [channels.createCounterpart]: service.createCounterpart, [channels.updateCounterpart]: service.updateCounterpart,
    [channels.abilities]: service.abilities, [channels.usage]: service.usage, [channels.audit]: service.audit, [channels.prompt]: service.prompt, [channels.spending]: service.spending, [channels.serviceUsage]: service.serviceUsage, [channels.team]: service.team, [channels.evals]: service.evals,
    [channels.standingGrants]: service.standingGrants, [channels.allowFolder]: service.allowFolder, [channels.revokeGrant]: service.revokeGrant, [channels.setChatModel]: service.setChatModel,
    [channels.renameChat]: service.renameChat, [channels.deleteChat]: service.deleteChat,
    // The owner picks the place in a system window. The page never learns it.
    [channels.exportChat]: async (id) => {
      const { chat, bot, state } = await service.exportChat(id);
      const name = chatFileName(chat.title);
      const { canceled, filePath } = await dialog.showSaveDialog(window, { title: "Save this chat", defaultPath: name, filters: [{ name: "Markdown", extensions: ["md"] }] });
      if (canceled || !filePath) return;
      await writeFile(filePath, chatMarkdown(chat, bot, state)).catch(() => { throw new Error("The chat could not be saved there. Choose another folder."); });
    },
    [channels.ownerProfile]: service.ownerProfile, [channels.saveOwnerProfile]: service.saveOwnerProfile, [channels.facts]: service.facts, [channels.changeFact]: service.changeFact,
    [channels.folders]: service.folders,
    // On this computer the path comes from the system window, never from the page. A server takes only its own project folders.
    [channels.chooseFolder]: async (path) => {
      if (host.remote) return service.setFolder(path);
      const { canceled, filePaths } = await dialog.showOpenDialog(window, { title: "Choose a project folder", properties: ["openDirectory", "createDirectory"] });
      return canceled || !filePaths[0] ? null : service.setFolder(filePaths[0]);
    },
    [channels.chooseSshKey]: async () => {
      const { canceled, filePaths } = await dialog.showOpenDialog(window, { title: "Choose your private SSH key", defaultPath: join(app.getPath("home"), ".ssh"), properties: ["openFile", "showHiddenFiles"] });
      return canceled || !filePaths[0] ? null : checkKeyFile(filePaths[0]);
    },
    [channels.ownSshKey]: () => RemoteHost.ownKey(join(data, "ssh")),
    [channels.openLink]: (value) => {
      const url = webLink(value);
      if (!url) throw new Error("That link could not be opened.");
      return shell.openExternal(url).catch(() => { throw new Error("That link could not be opened."); });
    },
    [channels.settings]: service.settings, [channels.credential]: service.credential, [channels.saveSettings]: service.saveSettings,
    [channels.saveKey]: service.saveKey, [channels.models]: service.models, [channels.modelServices]: service.modelServices, [channels.codexStatus]: service.codexStatus,
    [channels.connectChatGpt]: service.connectChatGpt, [channels.cancelChatGpt]: service.cancelChatGpt, [channels.disconnectChatGpt]: service.disconnectChatGpt,
    [channels.apps]: service.apps, [channels.saveAppsKey]: service.saveAppsKey, [channels.searchApps]: service.searchApps,
    [channels.connectApp]: service.connectApp, [channels.disconnectApp]: service.disconnectApp, [channels.moveAppAccess]: service.moveAppAccess, [channels.nameAppAccount]: service.nameAppAccount,
    [channels.appTools]: service.appTools, [channels.setAppToolClass]: service.setAppToolClass,
    [channels.mcpServers]: service.mcpServers, [channels.addMcpServer]: service.addMcpServer, [channels.removeMcpServer]: service.removeMcpServer,
    [channels.watch]: (id) => feed.watch(id === null ? null : idSchema.parse(id)),
    [channels.phone]: service.phone, [channels.setPhone]: service.setPhone, [channels.pairPhone]: service.pairPhone,
    [channels.revokePhone]: service.revokePhone, [channels.cancelPairing]: service.cancelPairing,
    [channels.update]: (own) => own === true ? service.own.update() : service.update(),
    [channels.startUpdate]: (own) => own === true ? service.own.startUpdate() : service.startUpdate(),
    [channels.devices]: () => browsers.state(), [channels.setDevices]: (on) => browsers.enable(on), [channels.deviceCode]: () => browsers.code(),
    [channels.cancelDeviceCode]: (code) => browsers.cancelCode(code), [channels.signOutDevice]: (id) => browsers.signOut(id),
    [channels.remote]: service.remote, [channels.connectRemote]: switched(service.connectRemote), [channels.switchComputer]: switched(service.switchComputer), [channels.removeRemote]: switched(service.removeRemote),
    [channels.status]: status,
    [channels.restartHost]: async () => { await host.restart().catch(() => {}); return status(); },
    [channels.openDataFolder]: async () => { if (await shell.openPath(data)) throw new Error("The data folder could not be opened."); },
    [channels.browser]: service.browser, [channels.browserAct]: service.browserAct,
    [channels.replay]: service.replay, [channels.replayPicture]: service.replayPicture,
    [channels.openDownloads]: async (id: unknown) => {
      if (host.remote) throw new Error("These files are on the server.");
      if (await shell.openPath(join(data, "browser", idSchema.parse(id), "files"))) throw new Error("The folder could not be opened.");
    },
    // On this computer the folder opens with the file selected. It is never run: a bot may have made it a program.
    [channels.openFile]: async (link: unknown) => {
      const { stream, path, name } = await linkedFile(await host.client(), link);
      if (!host.remote) {
        stream.destroy(); // it is there, inside the folder and no link
        const { path: root } = await service.workspace();
        return shell.showItemInFolder(join(root!, path));
      }
      try {
        const { canceled, filePath } = await dialog.showSaveDialog(window, { title: "Save this file", defaultPath: name });
        if (canceled || !filePath) return;
        const saved = await linkedFile(await host.client(), link);
        // Under another name until it is whole.
        await pipeline(saved.stream, createWriteStream(`${filePath}.part`)).then(() => rename(`${filePath}.part`, filePath)).catch(async (cause: unknown) => {
          await rm(`${filePath}.part`, { force: true });
          throw new Error("The file could not be saved there. Try again.", { cause });
        });
      } finally {
        stream.destroy();
      }
    },
    [channels.readDocument]: async (value: unknown, bytes: unknown) => {
      const name = z.string().max(300).parse(value);
      const kind = attachmentDocumentKind(name);
      if (!kind || !(bytes instanceof ArrayBuffer)) throw new Error("That kind of file cannot be read.");
      const text = await documentText(new Uint8Array(bytes), kind);
      return kind === ".zip" ? withUnpackedZip(await host.client(), name, Buffer.from(bytes), text) : text;
    },
    [channels.notify]: notify,
    [channels.setTheme]: (theme: unknown) => { nativeTheme.themeSource = z.enum(["system", "light", "dark"]).parse(theme); },
    [channels.copyDiagnostics]: diagnostics,
    [channels.copyMessage]: (text: unknown) => { clipboard.writeText(z.string().max(2_000_000).parse(text)); },
    [channels.reportBadAnswer]: service.reportBadAnswer,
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
    await Promise.all([phone.close(), browsers.close()]);
    await host.close();
  };
  if (!smoke) {
    app.on("second-instance", bringForward);
    app.on("before-quit", (event) => {
      if (shuttingDown) return;
      event.preventDefault();
      shuttingDown = true;
      void shutdown().then(() => app.quit(), () => app.exit(1));
    });
    let tray: Tray | undefined;
    const showTray = () => {
      if (tray || process.platform === "darwin") return; // a Mac keeps it in the Dock
      tray = new Tray(nativeImage.createFromPath(join(__dirname, "icon.ico")).resize({ width: 16, height: 16 }));
      tray.setToolTip("OpenDual");
      tray.setContextMenu(Menu.buildFromTemplate([{ label: "Open OpenDual", click: bringForward }, { type: "separator" }, { label: "Quit OpenDual", click: () => app.quit() }]));
      tray.on("click", bringForward);
    };
    const inBackground = process.argv.includes(BACKGROUND) || app.getLoginItemSettings().wasOpenedAtLogin;
    if (inBackground) showTray();
    else window.once("ready-to-show", () => window.show());
    app.on("activate", bringForward);
    window.on("close", (event) => {
      if (shuttingDown) return;
      event.preventDefault();
      window.hide();
      void keepsRunning(() => host.local(), host.remote ? () => host.client() : undefined).then((keep) => {
        if (window.isVisible()) return; // opened again meanwhile
        if (!keep) return app.quit();
        showTray();
        const told = join(data, "background-told");
        if (existsSync(told)) return;
        writeFileSync(told, "");
        new Notification({ title: "OpenDual is still running", body: "Your bots keep working. To stop it, choose Quit from its icon." }).show();
      }).catch(() => app.quit());
    });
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
      await desktopSmoke(service, host, credentialPath, phone, browsers);
      console.log("OpenDual desktop smoke passed.");
    } finally {
      await shutdown();
      window.destroy();
    }
    return;
  }
  void host.local().catch(() => {});
  if (host.remote) void host.client().catch(() => {});
  for (const access of [phone, browsers]) if (access.enabled) void access.start().catch(() => {}); // a failure shows in Settings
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
