// The encrypted channel between a paired phone and the companion. Portable: no Node built-ins, so the phone app
// uses the same code. The key comes from the pairing QR code and never crosses the network, so someone else on the
// same Wi-Fi can neither read the traffic nor act on it.
//
// Every message is sealed with XChaCha20-Poly1305 (random 24-byte nonces, so nonce reuse is not a practical risk).
// The additional data binds a message to its device and to its purpose, so a request cannot be replayed as a
// response or a stream frame. Inside, every message carries a timestamp and a random id, so the receiver can turn
// away old or repeated messages (see FreshnessGuard).
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { bytesToUtf8, randomBytes, utf8ToBytes } from "@noble/ciphers/utils.js";
import { z } from "zod";

export const PROTOCOL = "opendual-companion/v1";
export const KEY_BYTES = 32;
const NONCE_BYTES = 24;
/** The largest sealed message either side accepts. */
export const MAX_ENVELOPE_CHARS = 512 * 1024;

export type Purpose = "request" | "response" | "stream-open" | "frame";
export type Random = (bytes: number) => Uint8Array;

// Empty is valid text; the schemas below set the lengths they need.
const base64url = /^[A-Za-z0-9_-]*$/;
export const deviceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
export const envelopeSchema = z.strictObject({
  v: z.literal(1),
  d: deviceIdSchema,
  n: z.string().length(32).regex(base64url),
  c: z.string().min(1).max(MAX_ENVELOPE_CHARS).regex(base64url),
});
export type Envelope = z.infer<typeof envelopeSchema>;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function toBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!, b = bytes[i + 1], c = bytes[i + 2];
    out += ALPHABET[a >> 2]! + ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    if (b !== undefined) out += ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    if (c !== undefined) out += ALPHABET[c & 63]!;
  }
  return out;
}

export function fromBase64Url(text: string): Uint8Array {
  if (!base64url.test(text) || text.length % 4 === 1) throw new Error("Invalid base64url text.");
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let bits = 0, value = 0, index = 0;
  for (const char of text) {
    value = (value << 6) | ALPHABET.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (value >> bits) & 255;
    }
  }
  // Leftover bits must be zero, so every byte string has exactly one encoding.
  if (value & ((1 << bits) - 1)) throw new Error("Invalid base64url text.");
  return out;
}

export function newKey(random: Random = randomBytes): Uint8Array {
  return random(KEY_BYTES);
}

/** 16 random bytes: device ids and message ids. */
export function newId(random: Random = randomBytes): string {
  return toBase64Url(random(16));
}

const aad = (deviceId: string, purpose: Purpose) => utf8ToBytes(`${PROTOCOL}|${deviceId}|${purpose}`);

/** Every sealed payload carries these, so the receiver can check freshness. */
export interface Sealed {
  t: number;
  id: string;
}

export function seal(key: Uint8Array, deviceId: string, purpose: Purpose, payload: object, random: Random = randomBytes): Envelope {
  if (key.length !== KEY_BYTES) throw new Error("Invalid channel key.");
  const nonce = random(NONCE_BYTES);
  const sealed = xchacha20poly1305(key, nonce, aad(deviceId, purpose)).encrypt(utf8ToBytes(JSON.stringify(payload)));
  return { v: 1, d: deviceId, n: toBase64Url(nonce), c: toBase64Url(sealed) };
}

/** Throws unless the envelope was sealed with this key, for this device and purpose, and is unchanged. */
export function open(key: Uint8Array, envelope: Envelope, purpose: Purpose): unknown {
  if (key.length !== KEY_BYTES) throw new Error("Invalid channel key.");
  const plain = xchacha20poly1305(key, fromBase64Url(envelope.n), aad(envelope.d, purpose)).decrypt(fromBase64Url(envelope.c));
  return JSON.parse(bytesToUtf8(plain));
}

/**
 * Turns away messages that are too old, too far in the future, or already seen. Ids are remembered for twice the
 * window, so an id cannot come back once it has been forgotten: by then its timestamp is too old.
 */
export class FreshnessGuard {
  private readonly seen = new Map<string, number>();
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(windowMs = 60_000, now: () => number = Date.now) {
    this.windowMs = windowMs;
    this.now = now;
  }

  accept(message: Sealed): boolean {
    const now = this.now();
    for (const [id, at] of this.seen) if (now - at > 2 * this.windowMs) this.seen.delete(id);
    if (!Number.isFinite(message.t) || Math.abs(now - message.t) > this.windowMs || this.seen.has(message.id)) return false;
    this.seen.set(message.id, now);
    return true;
  }
}

/** What the pairing QR code holds. The key in it is the only copy that ever leaves the companion. */
export interface Pairing {
  urls: string[];
  deviceId: string;
  key: Uint8Array;
}

export function pairingLink({ urls, deviceId, key }: Pairing): string {
  const params = new URLSearchParams({ v: "1", d: deviceId, k: toBase64Url(key) });
  for (const url of urls) params.append("u", url);
  return `opendual://pair?${params.toString()}`;
}

export function parsePairingLink(text: string): Pairing {
  const prefix = "opendual://pair?";
  if (!text.startsWith(prefix)) throw new Error("Not an OpenDual pairing code.");
  const params = new URLSearchParams(text.slice(prefix.length));
  if (params.get("v") !== "1") throw new Error("This pairing code needs a newer OpenDual app.");
  const deviceId = deviceIdSchema.parse(params.get("d"));
  const key = fromBase64Url(params.get("k") ?? "");
  if (key.length !== KEY_BYTES) throw new Error("Invalid pairing key.");
  const urls = params.getAll("u").filter((url) => {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "http:" && !parsed.pathname.replace(/\/$/, "") && !parsed.search && !parsed.username;
    } catch {
      return false;
    }
  });
  if (!urls.length || urls.length > 4) throw new Error("Invalid pairing addresses.");
  return { urls, deviceId, key };
}
