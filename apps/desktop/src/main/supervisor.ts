import { once } from "node:events";
import { app, utilityProcess, type UtilityProcess } from "electron";
import { readToken, LOOPBACK, DEFAULT_PORT } from "@opendual/host/config";
import { hostClient, type HostClient } from "@opendual/host-client";
import type { PhoneFacts } from "@opendual/host/self";
import { settingsSchema } from "@opendual/protocol";
import { z } from "zod";
import type { Credentials } from "./credentials.ts";
import type { RemoteConfig, RemoteHost } from "./remote.ts";
import { loadMcpCredentials, type McpCredential } from "./tools-config.ts";

const workerMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), url: z.url() }),
  z.object({ type: z.literal("error"), message: z.string() }),
  z.object({ type: z.literal("phone?"), id: z.int() }),
]);

export class Supervisor {
  private readonly directory: string;
  private readonly worker: string;
  private readonly credentials: Credentials;
  private readonly smoke: boolean;
  private readonly remoteHost: RemoteHost;
  private child?: UtilityProcess;
  private opening?: Promise<HostClient>;
  private restartInProgress?: Promise<HostClient>;
  private connecting?: Promise<HostClient>;
  private readonly ports = new WeakMap<HostClient, number>();
  private closed = false;
  /** How phone access is, for the host to ask. Set once phone access exists: it needs this host first. */
  phone?: () => Promise<PhoneFacts>;

  constructor(directory: string, worker: string, credentials: Credentials, smoke: boolean, remote: RemoteHost) {
    this.directory = directory;
    this.worker = worker;
    this.credentials = credentials;
    this.smoke = smoke;
    this.remoteHost = remote;
  }

  /** Whether this desktop is using another computer's host, over SSH, instead of its own. */
  get remote(): RemoteConfig | null {
    return this.remoteHost.current();
  }

  /** The servers saved here, and the one in use. */
  get servers() {
    return this.remoteHost.list();
  }

  /** Changes which host this desktop uses (`change` edits the saved servers). One that cannot be reached changes nothing. */
  async useRemote(change: (remote: RemoteHost) => void): Promise<void> {
    const before = this.remoteHost.snapshot();
    change(this.remoteHost);
    try {
      // This computer's host keeps running: only what the window talks to changes.
      await this.disconnect();
      await this.client();
      await this.remoteHost.persist();
    } catch (error) {
      this.remoteHost.restore(before);
      await this.disconnect();
      await this.client().catch(() => {});
      throw error;
    }
  }

  /** The host the window shows: the server in use, or this computer's own. */
  client(): Promise<HostClient> {
    if (this.closed) return Promise.reject(new Error("OpenDual is closing."));
    const remote = this.remoteHost.current();
    return remote ? this.connecting ??= this.launchRemote(remote) : this.local();
  }

  /** This computer's own host, which runs whatever the window shows: its automations and its phone need it. */
  local(): Promise<HostClient> {
    if (this.closed) return Promise.reject(new Error("OpenDual is closing."));
    return this.restartInProgress ?? this.open();
  }

  /** This computer's host's loopback port, starting it if needed. It changes when the host restarts. */
  async port(): Promise<number> {
    const client = await this.local();
    const port = this.ports.get(client);
    if (port === undefined) throw new Error("The local OpenDual host has no port.");
    return port;
  }

  /** Where the host keeps its token, for local processes that verify it. */
  get dataDirectory(): string {
    return this.directory;
  }

  /** Restarts this computer's host, or with a server in use, connects to it again. */
  restart(): Promise<HostClient> {
    if (this.closed) return Promise.reject(new Error("OpenDual is closing."));
    if (this.remoteHost.current()) return this.disconnect().then(() => this.client());
    return this.restartInProgress ??= this.stopWorker().then(() => this.open()).finally(() => {
      this.restartInProgress = undefined;
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.disconnect();
    await this.stopWorker();
  }

  private async disconnect(): Promise<void> {
    this.remoteHost.close();
    await this.connecting?.catch(() => {});
    this.connecting = undefined;
  }

  private open(): Promise<HostClient> {
    if (this.closed) return Promise.reject(new Error("OpenDual is closing."));
    return this.opening ??= this.launch();
  }

  private async launch(): Promise<HostClient> {
    const args = [this.directory, `--app-version=${app.getVersion()}`, ...(this.smoke ? ["--smoke-test"] : [])];
    let child: UtilityProcess;
    let mcpCredentials: McpCredential[];
    try {
      const env = await this.credentials.hostEnvironment();
      mcpCredentials = await loadMcpCredentials(this.directory, this.credentials);
      if (this.closed) throw new Error("OpenDual is closing.");
      child = utilityProcess.fork(this.worker, args, {
        serviceName: "OpenDual Host",
        env,
        stdio: "ignore",
      });
    } catch (error) {
      // Let open() assign the current attempt before clearing it.
      await Promise.resolve();
      this.opening = undefined;
      throw error;
    }
    this.child = child;
    return new Promise<HostClient>((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error("The local OpenDual host did not start in time."));
      }, 18_000);
      child.once("exit", () => {
        clearTimeout(timeout);
        if (this.child === child) {
          this.child = undefined;
          this.opening = undefined;
        }
        reject(new Error("The local OpenDual host stopped."));
      });
      let opened = false;
      child.on("message", (raw: unknown) => {
        const asked = workerMessage.safeParse(raw).data;
        if (asked?.type === "phone?") {
          const answer = this.phone?.() ?? Promise.reject(new Error("Phone access is not available."));
          void answer.then((value) => child.postMessage({ type: "phone", id: asked.id, value }), () => child.postMessage({ type: "phone", id: asked.id }));
          return;
        }
        if (opened) return;
        opened = true;
        clearTimeout(timeout);
        try {
          const message = workerMessage.parse(raw);
          if (message.type === "phone?") return;
          if (message.type === "error") throw new Error(message.message);
          const url = new URL(message.url);
          if (url.protocol !== "http:" || url.hostname !== LOOPBACK || !url.port) throw new Error("Invalid local host address.");
          const client = hostClient(Number(url.port), readToken(this.directory));
          this.ports.set(client, Number(url.port));
          resolve(client);
        } catch (error) {
          reject(error);
          child.kill();
        }
      });
      // Worker startup receives the tokens over its private port, outside the environment inherited by child programs.
      child.postMessage(mcpCredentials);
    });
  }

  private async launchRemote(remote: RemoteConfig): Promise<HostClient> {
    try {
      const port = await this.remoteHost.open();
      const client = hostClient(port, remote.token, `Could not verify OpenDual on ${remote.name}. Check the host token and that opendual-host is running.`, DEFAULT_PORT);
      this.ports.set(client, port);
      await client.request("/v1/settings", settingsSchema);
      this.remoteHost.onLost(() => { this.connecting = undefined; });
      return client;
    } catch (error) {
      this.remoteHost.close();
      await Promise.resolve();
      this.connecting = undefined;
      throw error;
    }
  }

  private async stopWorker(): Promise<void> {
    if (!this.child) await this.opening?.catch(() => {});
    const child = this.child;
    if (!child) return;
    const exited = once(child, "exit", { signal: AbortSignal.timeout(5000) }).catch(() => {
      child.kill();
      return once(child, "exit", { signal: AbortSignal.timeout(2000) });
    });
    child.postMessage("stop");
    await exited;
  }
}
