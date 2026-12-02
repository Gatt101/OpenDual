import { describe, expect, it } from "vitest";
import {
  bytesToUtf8, utf8ToBytes, FreshnessGuard, fromBase64Url, newId, newKey, open, pairingLink, parsePairingLink, seal, toBase64Url, type Envelope,
} from "../src/index.ts";

const deviceId = newId();

describe("seal and open", () => {
  it("round-trips a payload for the same key, device and purpose", () => {
    const key = newKey();
    const envelope = seal(key, deviceId, "request", { op: "conversations", t: 1, id: "x" });
    expect(open(key, envelope, "request")).toEqual({ op: "conversations", t: 1, id: "x" });
    expect(JSON.stringify(envelope)).not.toContain("conversations");
  });

  it("rejects a changed ciphertext, a wrong key, another device and another purpose", () => {
    const key = newKey();
    const envelope = seal(key, deviceId, "request", { hello: "world" });
    const flipped = envelope.c[0] === "A" ? "B" : "A";
    const tampered: Envelope = { ...envelope, c: flipped + envelope.c.slice(1) };
    expect(() => open(key, tampered, "request")).toThrow();
    expect(() => open(newKey(), envelope, "request")).toThrow();
    expect(() => open(key, { ...envelope, d: newId() }, "request")).toThrow();
    expect(() => open(key, envelope, "response")).toThrow();
  });

  it("uses a fresh nonce for every message", () => {
    const key = newKey();
    const nonces = new Set(Array.from({ length: 50 }, () => seal(key, deviceId, "frame", {}).n));
    expect(nonces.size).toBe(50);
  });
});

describe("FreshnessGuard", () => {
  it("accepts a message once, inside the window", () => {
    let now = 1_000_000;
    const guard = new FreshnessGuard(60_000, () => now);
    expect(guard.accept({ t: now, id: "a" })).toBe(true);
    expect(guard.accept({ t: now, id: "a" })).toBe(false); // replay
    expect(guard.accept({ t: now - 61_000, id: "b" })).toBe(false); // too old
    expect(guard.accept({ t: now + 61_000, id: "c" })).toBe(false); // too far ahead
    now += 200_000; // "a" is forgotten, but its timestamp is now far too old to come back
    expect(guard.accept({ t: 1_000_000, id: "a" })).toBe(false);
  });
});

describe("pairing link", () => {
  it("round-trips and rejects bad addresses", () => {
    const key = newKey();
    const urls = ["http://192.168.1.20:45433", "http://100.101.102.103:45433"];
    const link = pairingLink({ urls, deviceId, key });
    expect(link.startsWith("opendual://pair?")).toBe(true);
    const parsed = parsePairingLink(link);
    expect(parsed).toEqual({ urls, deviceId, key });
    expect(() => parsePairingLink(link.replace("v=1", "v=2"))).toThrow("newer");
    expect(() => parsePairingLink(pairingLink({ urls: ["https://evil.example/path?x=1"], deviceId, key }))).toThrow("addresses");
    expect(() => parsePairingLink("https://example.com")).toThrow("Not an OpenDual");
  });
});

describe("base64url", () => {
  it("round-trips every length and rejects non-canonical text", () => {
    for (let length = 0; length < 40; length++) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + length) & 255);
      expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes);
    }
    expect(toBase64Url(Uint8Array.from([251, 255]))).toBe("-_8");
    expect(() => fromBase64Url("-_9")).toThrow(); // leftover bits set
    expect(() => fromBase64Url("ab+/")).toThrow();
  });
});

describe("utf8", () => {
  it("matches the platform encoder for every kind of character", () => {
    const samples = ["", "plain ascii", "café", "नमस्ते", "日本語", "emoji 😀👍🏽", "mixed é😀z", "\u0000\u007f\u0080\u07ff\u0800\uffff"];
    for (const text of samples) {
      const bytes = utf8ToBytes(text);
      expect(bytes).toEqual(new TextEncoder().encode(text));
      expect(bytesToUtf8(bytes)).toBe(text);
    }
    const long = "😀é".repeat(10_000);
    expect(bytesToUtf8(utf8ToBytes(long))).toBe(long);
  });

  it("rejects malformed bytes", () => {
    for (const bad of [[0x80], [0xc0, 0x80], [0xe0, 0x80, 0x80], [0xed, 0xa0, 0x80], [0xf5, 0x80, 0x80, 0x80], [0xe2, 0x82]]) {
      expect(() => bytesToUtf8(Uint8Array.from(bad)), bad.join(",")).toThrow();
    }
  });
});
