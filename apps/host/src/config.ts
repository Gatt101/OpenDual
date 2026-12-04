import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const LOOPBACK = "127.0.0.1";
export const DEFAULT_PORT = 45432;

export function localConfig() {
  const port = Number(process.env.OPENDUAL_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("OPENDUAL_PORT must be a TCP port between 1 and 65535.");
  }
  return { port, dataDir: resolve(process.env.OPENDUAL_DATA_DIR ?? ".opendual") };
}

export function tokenPath(dataDir: string): string {
  return join(dataDir, "host-token");
}

export function readToken(dataDir: string): string {
  const token = readFileSync(tokenPath(dataDir), "utf8").trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("Invalid token in the OpenDual data directory.");
  return token;
}

export function hostIdentityProof(token: string, port: number, nonce: string): string {
  return createHmac("sha256", token).update(`opendual-host/v1\0${port}\0${nonce}`).digest("base64url");
}

const SECRET_NAMES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "COMPOSIO_API_KEY"];

/** Removes the provider keys in `environment` from text a provider sent back, before it is saved or shown. */
/**
 * OpenAI-compatible keys the desktop saved, by server origin (OPENDUAL_OPENAI_KEYS, a JSON object). Each key is
 * sent only to its own origin.
 */
export function savedOpenAIKeys(environment: NodeJS.ProcessEnv): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(environment.OPENDUAL_OPENAI_KEYS ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""));
  } catch {
    return {};
  }
}

export function secretRedactor(environment: NodeJS.ProcessEnv, extra: readonly string[] = []): (message: string) => string {
  const secrets = [...SECRET_NAMES.map((name) => environment[name]), ...Object.values(savedOpenAIKeys(environment)), ...extra]
    .filter((value): value is string => Boolean(value))
    .sort((left, right) => right.length - left.length);
  return (message) => secrets.reduce((safe, secret) => safe.replaceAll(secret, "[redacted]"), message);
}
