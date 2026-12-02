import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deviceIdSchema, fromBase64Url, KEY_BYTES, newId, newKey, toBase64Url } from "@opendual/secure-channel";
import { z } from "zod";

const storedSchema = z.object({
  version: z.literal(1),
  devices: z.array(z.object({
    id: deviceIdSchema,
    name: z.string(),
    key: z.string(),
    pairedAt: z.number(),
  })),
});

interface Paired { id: string; name: string; key: Uint8Array; pairedAt: number }
interface Pending { id: string; key: Uint8Array; expiresAt: number }

export interface DeviceInfo {
  id: string;
  name: string | null;
  status: "pending" | "paired";
  pairedAt: number | null;
  expiresAt: number | null;
  lastSeenAt: number | null;
}

export type KnownDevice = { id: string; key: Uint8Array } & ({ paired: true; name: string } | { paired: false });

/**
 * Paired devices and their keys, saved in the companion's private directory. Pairing offers live only in memory:
 * an offer lost to a restart is simply made again.
 */
export class DeviceRegistry {
  private readonly path: string;
  private readonly now: () => number;
  private readonly paired = new Map<string, Paired>();
  private readonly pending = new Map<string, Pending>();
  private readonly seen = new Map<string, number>();

  constructor(dataDir: string, now: () => number) {
    this.path = join(dataDir, "devices.json");
    this.now = now;
    let raw: string;
    try {
      raw = readFileSync(this.path, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
    for (const device of storedSchema.parse(JSON.parse(raw)).devices) {
      const key = fromBase64Url(device.key);
      if (key.length !== KEY_BYTES) throw new Error("A saved device key is invalid.");
      this.paired.set(device.id, { ...device, key });
    }
  }

  /** A new pairing offer. Only one is ever live: making one cancels any earlier, unused code. */
  offer(ttlMs: number): { id: string; key: Uint8Array; expiresAt: number } {
    this.pending.clear();
    const pending = { id: newId(), key: newKey(), expiresAt: this.now() + ttlMs };
    this.pending.set(pending.id, pending);
    return pending;
  }

  get(id: string): KnownDevice | undefined {
    const paired = this.paired.get(id);
    if (paired) return { id, key: paired.key, paired: true, name: paired.name };
    const pending = this.pending.get(id);
    if (pending && pending.expiresAt > this.now()) return { id, key: pending.key, paired: false };
    return undefined;
  }

  /** Turns a live offer into a paired device. The offer cannot be used again. */
  complete(id: string, name: string): boolean {
    const pending = this.pending.get(id);
    if (!pending || pending.expiresAt <= this.now()) return false;
    this.pending.delete(id);
    this.paired.set(id, { id, name, key: pending.key, pairedAt: this.now() });
    this.save();
    return true;
  }

  /** Cancels an unused pairing offer. A device that already paired is untouched. */
  cancel(id: string): boolean {
    return this.pending.delete(id);
  }

  touch(id: string): void {
    this.seen.set(id, this.now());
  }

  revoke(id: string): boolean {
    const wasPaired = this.paired.delete(id);
    const wasPending = this.pending.delete(id);
    if (wasPaired) this.save();
    this.seen.delete(id);
    return wasPaired || wasPending;
  }

  list(): DeviceInfo[] {
    this.prune();
    return [
      ...[...this.paired.values()].map((device) => ({
        id: device.id, name: device.name, status: "paired" as const, pairedAt: device.pairedAt, expiresAt: null,
        lastSeenAt: this.seen.get(device.id) ?? null,
      })),
      ...[...this.pending.values()].map((device) => ({
        id: device.id, name: null, status: "pending" as const, pairedAt: null, expiresAt: device.expiresAt, lastSeenAt: null,
      })),
    ];
  }

  private prune(): void {
    for (const [id, pending] of this.pending) if (pending.expiresAt <= this.now()) this.pending.delete(id);
  }

  private save(): void {
    const devices = [...this.paired.values()].map(({ key, ...device }) => ({ ...device, key: toBase64Url(key) }));
    const temporary = `${this.path}.${newId()}`;
    try {
      writeFileSync(temporary, JSON.stringify({ version: 1, devices }), { flag: "wx", mode: 0o600 });
      renameSync(temporary, this.path);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}
