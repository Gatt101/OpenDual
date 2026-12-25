import type { OwnerControls } from "@opendual/host/owner-controls";
import { controlRequestSchema } from "@opendual/protocol/controls";
import { z } from "zod";
import type { DeviceCode, DevicesState } from "../shared/bridge.ts";
import { Access, type AccessOptions } from "./access.ts";
import type { TailnetAddress } from "./tailnet.ts";

const browsersSchema = z.array(z.object({ id: z.string(), name: z.string(), usedAt: z.number() }));
const codeSchema = z.object({ code: z.string(), expiresAt: z.number() });

/** Runs a control for a browser. What this computer's owner picks in its own window is not for another computer to choose. */
export async function browserControl(own: OwnerControls, input: unknown): Promise<unknown> {
  const { method, args } = controlRequestSchema.parse(input);
  if (method === "setFolder") throw new Error("Choose the project folder in OpenDual on that computer.");
  if (method === "addMcpServer" && (args[0] as { command?: unknown } | null | undefined)?.command !== undefined) {
    throw new Error("From a browser, add MCP servers by web address.");
  }
  return own[method](...args);
}

/** Lets browsers on the owner's other computers show this computer's OpenDual. */
export class BrowserAccess extends Access {
  private readonly own: OwnerControls;
  private readonly tailnet?: TailnetAddress;

  /** Without `tailnet`, only this computer's own browsers can open it. */
  constructor(options: AccessOptions, own: OwnerControls, tailnet?: TailnetAddress) {
    super(options);
    this.own = own;
    this.tailnet = tailnet;
  }

  async state(): Promise<DevicesState> {
    const running = Boolean(this.ready);
    const browsers = running ? browsersSchema.parse(await this.command({ cmd: "browsers" })) : [];
    const shared = this.tailnet?.state ?? { address: null, next: null, error: null };
    return { enabled: this.enabled, running, browsers, ...shared, error: this.error ?? shared.error };
  }

  async enable(on: unknown): Promise<DevicesState> {
    await this.turn(z.boolean().parse(on));
    return this.state();
  }

  async code(): Promise<DeviceCode> {
    return codeSchema.parse(await this.command({ cmd: "code" }));
  }

  /** Stops an unused code from working. One made since then goes on. */
  async cancelCode(code: unknown): Promise<void> {
    if (this.ready) await this.command({ cmd: "cancel", code: z.string().max(100).parse(code) });
  }

  async signOut(browser: unknown): Promise<DevicesState> {
    await this.command({ cmd: "sign-out", browser: z.string().min(1).max(100).parse(browser) });
    return this.state();
  }

  protected override answer(what: string, args: unknown[]): Promise<unknown> {
    if (what === "control") return browserControl(this.own, args[0]);
    if (what === "restart") return this.options.host.restartLocal().then(() => null);
    return super.answer(what, args);
  }

  /** Where the service listens, for the smoke test. */
  get port(): number | undefined {
    return this.ready?.port;
  }

  protected override opened(port: number): void {
    this.tailnet?.start(port);
  }

  protected override closed(): void {
    this.tailnet?.stop();
  }
}
