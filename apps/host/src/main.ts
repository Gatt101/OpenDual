import { serverPhone } from "./admin-socket.ts";
import { localConfig, secretRedactor } from "./config.ts";
import { startHost, type OpenDualHost } from "./host.ts";
import { KeyFile } from "./key-file.ts";
import { prepareDataDirectory } from "./private-data.ts";
import { workerEnvironment } from "./saved-keys.ts";
import { serverUpdater } from "./updates.ts";
import { applySetup, readServerConfig } from "./server-config.ts";
import { headerSecrets } from "./tools-config.ts";

/** Where a server keeps project folders: besides its own data, the only place the service may write (deploy/vps, deploy/docker). */
const SERVER_PROJECTS = "/srv/opendual";
const PHONE_SOCKET = "/run/opendual-phone/admin.sock";

/** What the process was started with, before any saved key. */
const environment = { ...process.env };
let host: OpenDualHost | undefined;
let stopping = false;
let restarting = Promise.resolve();

async function start(): Promise<OpenDualHost> {
  const config = localConfig();
  const vps = environment.OPENDUAL_VPS === "1";
  prepareDataDirectory(config.dataDir);
  const keys = new KeyFile(config.dataDir);
  const setup = vps ? readServerConfig(environment.CREDENTIALS_DIRECTORY ?? "/etc/opendual") : undefined;
  const used = setup && await applySetup(config.dataDir, keys, setup);
  const next = workerEnvironment(environment, keys.saved());
  for (const name of Object.keys(process.env)) if (!(name in next)) delete process.env[name];
  Object.assign(process.env, next);
  const phone = vps ? serverPhone(PHONE_SOCKET) : undefined;
  // The npm package has its version built in. A server's is the tag of its image.
  const version = process.env.OPENDUAL_VERSION ?? /:v(\d[\w.-]*)$/.exec(environment.OPENDUAL_IMAGE ?? "")?.[1];
  const updates = environment.OPENDUAL_UPDATES;
  const updater = updates ? serverUpdater(config.dataDir, updates, version)
    : { version, manual: vps ? "sudo opendual update <commit>" : version ? "npx opendual@latest" : "git pull" };
  const started = await startHost({
    ...config,
    version,
    redactProviderError: secretRedactor(process.env, await headerSecrets(config.dataDir)),
    ...(vps && { serverWorkspace: setup?.workspace ?? SERVER_PROJECTS, commandsSocket: environment.OPENDUAL_COMMANDS_SOCKET || undefined }),
    ...(setup && { initialSettings: setup.settings }),
    ...(used && { setup: setup.settings }),
    ...(phone && { phone: async () => {
      const { enabled, running, devices } = await phone.state();
      return { enabled, running, paired: devices.filter(({ status }) => status === "paired").length };
    } }),
    manage: { vault: keys, phone, updater, ...(vps && { serverRoot: SERVER_PROJECTS }), restart },
  });
  used?.();
  console.log(`OpenDual host is listening at ${started.url}`);
  return started;
}

/** Starts again in this process, so systemd sees no crash and the phone service keeps running. */
function restart(): void {
  if (stopping) return;
  // After any restart already under way, which may have read the files before this change.
  restarting = restarting.then(async () => {
    if (stopping) return;
    await host?.close();
    if (!stopping) host = await start();
  }).catch(fail);
}

function fail(error: unknown): void {
  console.error(error instanceof Error ? error.message : "Could not start the OpenDual host.");
  process.exit(1);
}

function shutdown(): void {
  if (stopping) return;
  stopping = true;
  if (process.connected) process.disconnect?.();
  void (async () => {
    await restarting;
    await host?.close();
  })().catch(() => { process.exitCode = 1; });
}

start().then((started) => {
  host = started;
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  // Started by `npx opendual`, this ends with it, however it ended.
  if (process.connected) process.once("disconnect", shutdown);
}).catch(fail);
