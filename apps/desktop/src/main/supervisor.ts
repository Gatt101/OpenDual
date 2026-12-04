import { once } from "node:events";
import { utilityProcess, type UtilityProcess } from "electron";
import { readToken, LOOPBACK } from "@opendual/host/config";
import { hostClient, type HostClient } from "@opendual/host-client";
import { z } from "zod";
import type { Credentials } from "./credentials.ts";
import { loadMcpCredentials, type McpCredential } from "./tools-config.ts";

const workerMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), url: z.url() }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);

export class Supervisor {
  private readonly directory: string;
  private readonly worker: string;
  private readonly credentials: Credentials;
  private readonly smoke: boolean;
  private child?: UtilityProcess;
  private opening?: Promise<HostClient>;
  private restartInProgress?: Promise<HostClient>;
  private readonly ports = new WeakMap<HostClient, number>();
  private closed = false;

  constructor(directory: string, worker: string, credentials: Credentials, smoke: boolean) {
    this.directory = directory;
    this.worker = worker;
    this.credentials = credentials;
    this.smoke = smoke;
  }

  client(): Promise<HostClient> {
    if (this.closed) return Promise.reject(new Error("OpenDual is closing."));
    return this.restartInProgress ?? this.open();
  }

  /** The running host's loopback port, starting the host if needed. It changes when the host restarts. */
  async port(): Promise<number> {
    const client = await this.client();
    const port = this.ports.get(client);
    if (port === undefined) throw new Error("The local OpenDual host has no port.");
    return port;
  }

  /** Where the host keeps its token, for local processes that verify it. */
  get dataDirectory(): string {
    return this.directory;
  }

  restart(): Promise<HostClient> {
    if (this.closed) return Promise.reject(new Error("OpenDual is closing."));
    return this.restartInProgress ??= this.stopWorker().then(() => this.open()).finally(() => {
      this.restartInProgress = undefined;
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.stopWorker();
  }

  private open(): Promise<HostClient> {
    if (this.closed) return Promise.reject(new Error("OpenDual is closing."));
    return this.opening ??= this.launch();
  }

  private async launch(): Promise<HostClient> {
    const args = this.smoke ? [this.directory, "--smoke-test"] : [this.directory];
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
      child.once("message", (raw: unknown) => {
        clearTimeout(timeout);
        try {
          const message = workerMessage.parse(raw);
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
