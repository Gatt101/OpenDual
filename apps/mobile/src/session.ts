// The pairing this phone holds, kept in the platform's secure storage (Android Keystore-backed).
import { companionClient } from "@opendual/companion-client";
import { deviceIdSchema, fromBase64Url, KEY_BYTES, toBase64Url, type Pairing } from "@opendual/secure-channel";
import { getRandomBytes } from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { z } from "zod";

const STORAGE_KEY = "opendual.pairing";

const storedSchema = z.object({
  urls: z.array(z.string()).min(1).max(4),
  deviceId: deviceIdSchema,
  key: z.string(),
  name: z.string(),
});

export interface Session {
  pairing: Pairing;
  name: string;
}

/** The platform's secure random source. The channel never falls back to anything weaker. */
export const random = (bytes: number) => getRandomBytes(bytes);

export async function loadSession(): Promise<Session | null> {
  try {
    const raw = await SecureStore.getItemAsync(STORAGE_KEY);
    if (!raw) return null;
    const stored = storedSchema.parse(JSON.parse(raw));
    const key = fromBase64Url(stored.key);
    if (key.length !== KEY_BYTES) return null;
    return { pairing: { urls: stored.urls, deviceId: stored.deviceId, key }, name: stored.name };
  } catch {
    return null; // unreadable storage means pairing again, never a crash
  }
}

export async function saveSession({ pairing, name }: Session): Promise<void> {
  await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify({
    urls: pairing.urls, deviceId: pairing.deviceId, key: toBase64Url(pairing.key), name,
  }));
}

export async function clearSession(): Promise<void> {
  await SecureStore.deleteItemAsync(STORAGE_KEY);
}

export const clientFor = (pairing: Pairing) => companionClient({ pairing, random });
