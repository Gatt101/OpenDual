// Who may use OpenDual from a browser: someone with a one-time code made on the server, and from then on that browser.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const CODE_MS = 10 * 60_000;
/** A browser that is not used for this long has to sign in again. */
export const SESSION_MS = 30 * 24 * 60 * 60_000;
/** How often use is written down. Every request would be a write every few seconds. */
const NOTE_MS = 60 * 60_000;
/** Letters and digits that are not mistaken for each other. */
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 12;

const savedSchema = z.object({
  version: z.literal(1),
  browsers: z.array(z.object({ id: z.string(), token: z.string(), name: z.string(), signedInAt: z.number(), usedAt: z.number() })),
});
/** A signed-in browser. `token` is only the hash of what it holds. */
type Browser = z.infer<typeof savedSchema>["browsers"][number];

const hash = (value: string) => createHash("sha256").update(value).digest();

/** What a code looks like however it was typed: with or without dashes, in small letters, with O for 0. */
const typed = (code: string) => code.toUpperCase().replace(/[\s-]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1");

/** A name to recognise a browser by. It is only what the browser says about itself. */
export function browserName(agent = ""): string {
  const browser = /Edg\//.test(agent) ? "Edge" : /OPR\//.test(agent) ? "Opera" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "A browser";
  const system = /Android/.test(agent) ? "Android" : /iPhone|iPad/.test(agent) ? "iOS" : /Windows/.test(agent) ? "Windows" : /Mac OS X/.test(agent) ? "macOS" : /CrOS/.test(agent) ? "ChromeOS" : /Linux/.test(agent) ? "Linux" : "";
  return system ? `${browser} on ${system}` : browser;
}

export class SignIn {
  private readonly path: string;
  private readonly now: () => number;
  private browsers: Browser[] = [];
  private offer?: { code: Buffer; expiresAt: number };

  constructor(dataDir: string, now: () => number) {
    this.path = join(dataDir, "browsers.json");
    this.now = now;
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
    try {
      this.browsers = savedSchema.parse(JSON.parse(text)).browsers;
    } catch {
      throw new Error(`${this.path} is damaged. Remove it, then sign in again.`);
    }
  }

  /** A new code, which ends any earlier one. Its 60 random bits cannot be guessed in time, so wrong ones lock nobody out. */
  code(): { code: string; expiresAt: number } {
    const code = [...randomBytes(CODE_LENGTH)].map((byte) => LETTERS[byte % LETTERS.length]).join("");
    const expiresAt = this.now() + CODE_MS;
    this.offer = { code: hash(code), expiresAt };
    return { code: code.replace(/(.{4})(?=.)/g, "$1-"), expiresAt };
  }

  cancel(code: string): void {
    if (this.offer && timingSafeEqual(this.offer.code, hash(typed(code)))) this.offer = undefined;
  }

  /** Signs a browser in with the code, once. Returns what it holds from now on: half in its cookie, half in the page. */
  redeem(code: string, name: string): { token: string; browser: Browser } | undefined {
    const offer = this.offer;
    if (!offer || offer.expiresAt <= this.now() || !timingSafeEqual(offer.code, hash(typed(code)))) return undefined;
    this.offer = undefined;
    const token = randomBytes(64).toString("base64url");
    const at = this.now();
    const browser = { id: randomUUID().slice(0, 8), token: hash(token).toString("hex"), name, signedInAt: at, usedAt: at };
    this.save([...this.list(), browser]);
    return { token, browser };
  }

  /** The browser a token belongs to. `noted` says that its time was extended, so its cookie should be too. */
  use(token: string): { browser: Browser; noted: boolean } | undefined {
    const key = hash(token).toString("hex");
    const browser = this.list().find((item) => item.token === key);
    if (!browser) return undefined;
    const noted = this.now() - browser.usedAt >= NOTE_MS;
    if (noted) {
      browser.usedAt = this.now();
      this.save(this.list());
    }
    return { browser, noted };
  }

  list(): Browser[] {
    return this.browsers.filter(({ usedAt }) => usedAt + SESSION_MS > this.now());
  }

  /** Signs out one browser, or without an id every one. Returns those that were signed in. */
  end(id?: string): Browser[] {
    const ended = this.list().filter((browser) => id === undefined || browser.id === id);
    if (ended.length) this.save(this.list().filter((browser) => !ended.includes(browser)));
    return ended;
  }

  private save(browsers: Browser[]): void {
    const temporary = `${this.path}.${randomUUID()}`;
    try {
      writeFileSync(temporary, JSON.stringify({ version: 1, browsers }), { flag: "wx", mode: 0o600 });
      renameSync(temporary, this.path);
    } finally {
      rmSync(temporary, { force: true });
    }
    this.browsers = browsers;
  }
}
