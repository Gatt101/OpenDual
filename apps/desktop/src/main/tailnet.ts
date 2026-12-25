// The https:// address other computers open: Tailscale carries it from this computer to the owner's own devices, and to
// nobody else. It is shared in Tailscale's foreground mode, which lasts only as long as the program started here and
// refuses to replace anything the owner shares themselves.
// ponytail: on macOS and Linux that program outlives a crash of this app. End a left-over one at start before shipping there.
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { z } from "zod";
import type { DevicesState } from "../shared/bridge.ts";

const DOWNLOAD = "https://tailscale.com/download";
const RETRY_MS = 10_000;
const STATUS_MS = 15_000;
/** Only what a status or a refusal needs. The program runs for days. */
const MAX_OUTPUT = 100_000;

type Program = ChildProcessByStdio<null, Readable, Readable>;
export type RunTailscale = (args: string[], signal: AbortSignal) => Program;

/** Full paths only: a name alone could start another program of that name. */
const places = process.platform === "win32" ? [join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe")]
  : process.platform === "darwin" ? ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"]
    : ["/usr/bin/tailscale", "/usr/local/bin/tailscale"];

class Missing extends Error {}

const runTailscale: RunTailscale = (args, signal) => {
  const program = places.find((path) => existsSync(path));
  if (!program) throw new Missing("Other computers reach this one through Tailscale, which isn't installed here yet. Install it on both computers and sign in with the same account.");
  return spawn(program, args, { signal, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
};

const statusSchema = z.object({
  BackendState: z.string(),
  Self: z.object({ DNSName: z.string().optional() }).nullish(),
});

/** Everything the program writes, until it ends. `heard` gets all of it so far, each time there is more. */
function output(program: Program, heard?: (text: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    for (const stream of [program.stdout, program.stderr]) {
      stream.setEncoding("utf8").on("data", (part: string) => {
        text = (text + part).slice(-MAX_OUTPUT);
        heard?.(text);
      });
    }
    program.once("error", reject);
    program.once("close", () => resolve(text));
  });
}

function refusal(text: string): string {
  if (/already/i.test(text)) return "Tailscale already shares something else at this computer's address. Turn that off in Tailscale first, and OpenDual tries again.";
  if (process.platform !== "win32" && /denied|permission|operator/i.test(text)) return "Tailscale does not let OpenDual share this computer. In a terminal, run: sudo tailscale set --operator=$USER";
  return "Tailscale could not share this computer. OpenDual keeps trying.";
}

export type Tailnet = Pick<DevicesState, "address" | "next" | "error">;

export class TailnetAddress {
  private readonly run: RunTailscale;
  private readonly retryMs: number;
  private now: Tailnet = { address: null, next: null, error: null };
  private sharing?: AbortController;

  constructor(run: RunTailscale = runTailscale, retryMs = RETRY_MS) {
    this.run = run;
    this.retryMs = retryMs;
  }

  get state(): Tailnet {
    return this.now;
  }

  /** Shares this port of this computer, and keeps trying: the owner may install or open Tailscale meanwhile. */
  start(port: number): void {
    this.stop();
    const sharing = this.sharing = new AbortController();
    const { signal } = sharing;
    const tell = (state: Partial<Tailnet>) => { if (!signal.aborted) this.now = { address: null, next: null, error: null, ...state }; };
    const attempt = async () => {
      try {
        const name = await this.name(signal);
        if (signal.aborted) return;
        const text = await output(this.run(["serve", "--https=443", `http://127.0.0.1:${port}`], signal), (soFar) => {
          const allow = /https:\/\/login\.tailscale\.com\/[\w/?=&.-]+/.exec(soFar)?.[0];
          if (soFar.includes(`https://${name}`)) tell({ address: `https://${name}` });
          else if (allow) tell({ next: { label: "Allow it on Tailscale's page", url: allow }, error: "Tailscale needs your permission once before it shares this computer with your other devices." });
        }).catch(() => "");
        tell({ error: refusal(text) });
      } catch (error) {
        tell({
          error: error instanceof Error ? error.message : refusal(""),
          next: error instanceof Missing ? { label: "Get Tailscale", url: DOWNLOAD } : null,
        });
      }
      if (!signal.aborted) setTimeout(() => { if (!signal.aborted) void attempt(); }, this.retryMs);
    };
    void attempt();
  }

  stop(): void {
    this.sharing?.abort();
    this.sharing = undefined;
    this.now = { address: null, next: null, error: null };
  }

  /** This computer's name among the owner's devices. */
  private async name(signal: AbortSignal): Promise<string> {
    const text = await output(this.run(["status", "--json", "--peers=false"], AbortSignal.any([signal, AbortSignal.timeout(STATUS_MS)]))).catch(() => "");
    let status: z.infer<typeof statusSchema>;
    try {
      status = statusSchema.parse(JSON.parse(text));
    } catch (cause) {
      throw new Error("Tailscale isn't running on this computer. Open it, and OpenDual tries again.", { cause });
    }
    if (status.BackendState !== "Running") throw new Error("Tailscale isn't connected on this computer. Open it and sign in, and OpenDual tries again.");
    const name = status.Self?.DNSName?.replace(/\.$/, "") ?? "";
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(name)) throw new Error("This computer has no name in Tailscale. Turn on MagicDNS in Tailscale's settings, and OpenDual tries again.");
    return name;
  }
}
