import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { utilityProcess, type UtilityProcess } from "electron";
import { z } from "zod";
import type { Supervisor } from "./supervisor.ts";

const workerMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), port: z.int(), urls: z.array(z.string()).default([]) }),
  z.object({ type: z.literal("error"), message: z.string() }),
  z.object({ type: z.literal("result"), id: z.string(), ok: z.boolean(), value: z.unknown().optional(), error: z.string().optional() }),
  z.object({ type: z.literal("ask"), id: z.string(), what: z.string(), args: z.array(z.unknown()) }),
]);

export interface AccessOptions {
  /** What the owner knows it as, such as "Phone access". */
  name: string;
  /** Where it is remembered whether it is on. */
  settingsPath: string;
  /** The program that faces the network, and the private folder it keeps its own things in. */
  worker: string;
  workerDir: string;
  host: Supervisor;
  smoke: boolean;
}

/** A way in for the owner's other devices: whether it is on (remembered across launches), and its own process while it is. */
export class Access {
  protected readonly options: AccessOptions;
  protected ready?: { port: number; urls: string[] };
  protected error: string | null = null;
  private child?: UtilityProcess;
  private starting?: Promise<void>;
  private stopping = false;
  private closing = false;
  private turning: Promise<void> = Promise.resolve();
  private readonly pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private next = 0;

  constructor(options: AccessOptions) {
    this.options = options;
  }

  get enabled(): boolean {
    try {
      return z.object({ enabled: z.boolean() }).parse(JSON.parse(readFileSync(this.options.settingsPath, "utf8"))).enabled;
    } catch {
      return false;
    }
  }

  /** One change at a time: on again while still stopping would find the old process and start none. */
  protected turn(on: boolean): Promise<void> {
    const turned = this.turning.then(async () => {
      writeFileSync(this.options.settingsPath, JSON.stringify({ enabled: on }), { mode: 0o600 });
      if (on) await this.start().catch(() => {}); // the error is shown in the state
      else await this.stop();
    });
    this.turning = turned.catch(() => {});
    return turned;
  }

  /** Stops it for good, as the app quits. It stays on for the next launch. */
  close(): Promise<void> {
    this.closing = true;
    return this.stop();
  }

  /** What the process asks of the desktop. Its host's port changes when the host restarts, so it asks each time. */
  protected answer(what: string, _args: unknown[]): Promise<unknown> {
    return what === "host" ? this.options.host.port() : Promise.reject(new Error("The desktop does not answer that."));
  }

  /** Called when the process listens, and when it no longer does. */
  protected opened(_port: number): void {}
  protected closed(): void {}

  start(): Promise<void> {
    if (this.closing) return Promise.reject(new Error("OpenDual is closing."));
    return this.starting ??= this.launch().finally(() => { this.starting = undefined; });
  }

  async stop(): Promise<void> {
    await this.starting?.catch(() => {});
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    const exited = once(child, "exit", { signal: AbortSignal.timeout(5000) }).catch(() => {
      child.kill();
      return once(child, "exit", { signal: AbortSignal.timeout(2000) }).catch(() => {});
    });
    child.postMessage("stop");
    await exited;
    this.stopping = false;
  }

  private async launch(): Promise<void> {
    if (this.child) return;
    this.error = null;
    const { name, worker, workerDir, host, smoke } = this.options;
    const child = utilityProcess.fork(worker, [workerDir, host.dataDirectory, ...(smoke ? ["--smoke-test"] : [])], {
      serviceName: `OpenDual ${name}`, stdio: "ignore",
    });
    this.child = child;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error(`${name} did not start in time.`));
      }, 15_000);
      child.on("exit", () => {
        clearTimeout(timeout);
        if (this.child === child) {
          this.child = undefined;
          this.ready = undefined;
          this.closed();
        }
        for (const waiter of this.pending.values()) waiter.reject(new Error(`${name} stopped.`));
        this.pending.clear();
        reject(new Error(`${name} stopped.`));
        // It stopped without being asked to: bring it back, unless it never got going.
        if (!this.stopping && this.enabled && this.error === null) setTimeout(() => { if (this.enabled) void this.start().catch(() => {}); }, 3000);
      });
      child.on("message", (raw: unknown) => {
        const message = workerMessage.safeParse(raw);
        if (!message.success) return;
        const data = message.data;
        if (data.type === "ready") {
          clearTimeout(timeout);
          this.ready = { port: data.port, urls: data.urls };
          this.opened(data.port);
          resolve();
        } else if (data.type === "error") {
          this.error = data.message;
        } else if (data.type === "ask") {
          void this.answer(data.what, data.args).then(
            (value) => child.postMessage({ type: "answer", id: data.id, ok: true, value }),
            (error: unknown) => child.postMessage({ type: "answer", id: data.id, ok: false, error: error instanceof Error ? error.message : "That did not work." }),
          );
        } else {
          const waiter = this.pending.get(data.id);
          this.pending.delete(data.id);
          if (data.ok) waiter?.resolve(data.value);
          else waiter?.reject(new Error(data.error ?? `${name} failed.`));
        }
      });
    });
  }

  protected command(message: { cmd: string } & Record<string, string>): Promise<unknown> {
    const child = this.child;
    if (!child) return Promise.reject(new Error(`${this.options.name} is off.`));
    const id = String(this.next++);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      child.postMessage({ ...message, id });
    });
  }
}
