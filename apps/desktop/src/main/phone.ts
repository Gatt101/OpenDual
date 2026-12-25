import type { PhoneControl } from "@opendual/host/owner-controls";
import { pairingViewSchema, phoneDevicesSchema } from "@opendual/protocol/controls";
import { z } from "zod";
import type { PairingView, PhoneState } from "../shared/bridge.ts";
import { Access } from "./access.ts";

const offerSchema = pairingViewSchema.extend({ link: z.string() });

/** Phone access, with the companion as its process. */
export class PhoneAccess extends Access implements PhoneControl {
  async state(): Promise<PhoneState> {
    const devices = this.ready ? phoneDevicesSchema.parse(await this.command({ cmd: "devices" })) : [];
    return { enabled: this.enabled, running: Boolean(this.ready), urls: this.ready?.urls ?? [], devices, error: this.error };
  }

  async enable(on: boolean): Promise<PhoneState> {
    await this.turn(on);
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
    if (this.ready) await this.command({ cmd: "cancel", deviceId });
  }

  async revoke(deviceId: string): Promise<PhoneState> {
    await this.command({ cmd: "revoke", deviceId });
    return this.state();
  }
}
