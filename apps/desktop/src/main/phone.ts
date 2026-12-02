import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { utilityProcess, type UtilityProcess } from "electron";
import { z } from "zod";
import type { PairingView, PhoneState } from "../shared/bridge.ts";
import type { Supervisor } from "./supervisor.ts";

const workerMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), port: z.int(), urls: z.array(z.string()) }),
  z.object({ type: z.literal("error"), message: z.string() }),
  z.object({ type: z.literal("result"), id: z.string(), ok: z.boolean(), value: z.unknown().optional(), error: z.string().optional() }),
  z.object({ type: z.literal("host?"), id: z.string() }),
]);
const deviceSchema = z.object({
  id: z.string(), name: z.string().nullable(), status: z.enum(["pending", "paired"]),
  pairedAt: z.number().nullable(), expiresAt: z.number().nullable(), lastSeenAt: z.number().nullable(),
});
const offerSchema = z.object({
  deviceId: z.string(), link: z.string(), urls: z.array(z.string()), expiresAt: z.number(),
  qr: z.object({ size: z.int().positive(), dark: z.array(z.boolean()) }),
});

/** Phone access: whether it is on (remembered across launches), and the companion process while it is. */
export class PhoneAccess {
  private readonly settingsPath: string;
  private readonly worker: string;
  private readonly companionDir: string;
  private readonly host: Supervisor;
  private readonly smoke: boolean;
  private child?: UtilityProcess;
  private starting?: Promise<void>;
  private ready?: { port: number; urls: string[] };
  private error: string | null = null;
  private stopping = false;
  private readonly pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private next = 0;

  constructor(settingsPath: string, worker: string, companionDir: string, host: Supervisor, smoke: boolean) {
    this.settingsPath = settingsPath;
    this.worker = worker;
    this.companionDir = companionDir;
    this.host = host;
    this.smoke = smoke;
  }

  get enabled(): boolean {
    try {
      return z.object({ enabled: z.boolean() }).parse(JSON.parse(readFileSync(this.settingsPath, "utf8"))).enabled;
    } catch {
      return false;
    }
  }

  async state(): Promise<PhoneState> {
    const devices = this.child && this.ready ? z.array(deviceSchema).parse(await this.command({ cmd: "devices" })) : [];
    return { enabled: this.enabled, running: Boolean(this.ready), urls: this.ready?.urls ?? [], devices, error: this.error };
  }

  async enable(on: boolean): Promise<PhoneState> {
    writeFileSync(this.settingsPath, JSON.stringify({ enabled: on }), { mode: 0o600 });
    if (on) await this.start().catch(() => {}); // the error is shown in the state
    else await this.stop();
    return this.state();
  }

  /** The view to draw. The link itself stays in the main process. */
  async pair(): Promise<PairingView> {
    const { link: _link, ...view } = await this.offer();
    return view;
  }

  /** A new pairing offer, link included. Only the main process (and its smoke test) sees the link. */
  async offer(): Promise<z.infer<typeof offerSchema>> {
    if (!this.ready) throw new Error("Turn on phone access first.");
    return offerSchema.parse(await this.command({ cmd: "pair" }));
  }

  /** Stops an unused pairing code from working. Never removes a paired device. */
  async cancelPairing(deviceId: string): Promise<void> {
    if (this.child) await this.command({ cmd: "cancel", deviceId });
  }

  async revoke(deviceId: string): Promise<PhoneState> {
    await this.command({ cmd: "revoke", deviceId });
    return this.state();
  }

  start(): Promise<void> {
    return this.starting ??= this.launch().finally(() => { this.starting = undefined; });
  }

  async stop(): Promise<void> {
    await this.starting?.catch(() => {});
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    const exited = once(child, "exit", { signal: AbortSignal.timeout(5000) }).catch(() => child.kill());
    child.postMessage("stop");
    await exited;
    this.stopping = false;
  }

  private async launch(): Promise<void> {
    if (this.child) return;
    this.error = null;
    const child = utilityProcess.fork(this.worker, [this.companionDir, this.host.dataDirectory, ...(this.smoke ? ["--smoke-test"] : [])], {
      serviceName: "OpenDual Companion", stdio: "ignore",
    });
    this.child = child;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error("Phone access did not start in time."));
      }, 15_000);
      child.on("exit", () => {
        clearTimeout(timeout);
        if (this.child === child) {
          this.child = undefined;
          this.ready = undefined;
        }
        for (const waiter of this.pending.values()) waiter.reject(new Error("Phone access stopped."));
        this.pending.clear();
        reject(new Error("Phone access stopped."));
        // It stopped without being asked to: bring it back, unless it never got going.
        if (!this.stopping && this.enabled && this.error === null) setTimeout(() => { void this.start().catch(() => {}); }, 3000);
      });
      child.on("message", (raw: unknown) => {
        const message = workerMessage.safeParse(raw);
        if (!message.success) return;
        const data = message.data;
        if (data.type === "ready") {
          clearTimeout(timeout);
          this.ready = { port: data.port, urls: data.urls };
          resolve();
        } else if (data.type === "error") {
          this.error = data.message;
        } else if (data.type === "host?") {
          void this.host.port().then(
            (port) => child.postMessage({ type: "host", id: data.id, port }),
            (error: unknown) => child.postMessage({ type: "host", id: data.id, error: error instanceof Error ? error.message : "The host is not running." }),
          );
        } else {
          const waiter = this.pending.get(data.id);
          this.pending.delete(data.id);
          if (data.ok) waiter?.resolve(data.value);
          else waiter?.reject(new Error(data.error ?? "Phone access failed."));
        }
      });
    });
  }

  private command(message: { cmd: "pair" | "devices" } | { cmd: "revoke" | "cancel"; deviceId: string }): Promise<unknown> {
    const child = this.child;
    if (!child) return Promise.reject(new Error("Phone access is off."));
    const id = String(this.next++);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      child.postMessage({ id, ...message });
    });
  }
}
