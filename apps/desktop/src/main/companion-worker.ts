// The companion, in its own utility process so a network-facing bug cannot reach the desktop's main process.
// It is controlled through process messages, never through a network port, and asks the desktop for the host's
// current port whenever it needs the host, so a restarted host (on a new port) is picked up.
import { startCompanion, type Companion } from "@opendual/companion";
import { DEFAULT_COMPANION_PORT } from "@opendual/companion/network";
import { readToken } from "@opendual/host/config";
import { hostClient } from "@opendual/host-client";
import { deviceIdSchema } from "@opendual/secure-channel";
import { z } from "zod";

interface ParentPort {
  postMessage(value: unknown): void;
  on(event: "message", callback: (message: { data: unknown }) => void): void;
}

const port = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;
const [companionDir, hostDir] = process.argv.slice(2);
if (!port || !companionDir || !hostDir) throw new Error("The OpenDual companion requires a desktop session.");
const smoke = process.argv.includes("--smoke-test");

const command = z.discriminatedUnion("cmd", [
  z.object({ id: z.string(), cmd: z.literal("pair") }),
  z.object({ id: z.string(), cmd: z.literal("devices") }),
  z.object({ id: z.string(), cmd: z.literal("revoke"), deviceId: deviceIdSchema }),
  z.object({ id: z.string(), cmd: z.literal("cancel"), deviceId: deviceIdSchema }),
]);
const hostAnswer = z.object({ type: z.literal("host"), id: z.string() }).and(
  z.union([z.object({ port: z.int().min(1).max(65_535) }), z.object({ error: z.string() })]),
);

async function run(parent: ParentPort, dataDir: string, hostData: string) {
  const asks = new Map<string, (answer: z.infer<typeof hostAnswer>) => void>();
  let next = 0;
  const hostPort = () => new Promise<number>((resolve, reject) => {
    const id = String(next++);
    const timer = setTimeout(() => {
      asks.delete(id);
      reject(new Error("The desktop did not answer."));
    }, 20_000);
    asks.set(id, (answer) => {
      clearTimeout(timer);
      if ("port" in answer) resolve(answer.port);
      else reject(new Error(answer.error));
    });
    parent.postMessage({ type: "host?", id });
  });

  let companion: Companion | undefined;
  let closing = false;
  parent.on("message", ({ data }) => {
    if (data === "stop") {
      if (closing) return;
      closing = true;
      void (companion?.close() ?? Promise.resolve()).then(() => process.exit(0), () => process.exit(1));
      return;
    }
    const answer = hostAnswer.safeParse(data);
    if (answer.success) {
      asks.get(answer.data.id)?.(answer.data);
      asks.delete(answer.data.id);
      return;
    }
    const request = command.safeParse(data);
    if (!request.success || !companion) return;
    try {
      const value = request.data.cmd === "pair" ? companion.pair()
        : request.data.cmd === "devices" ? companion.devices()
          : request.data.cmd === "cancel" ? companion.cancelPairing(request.data.deviceId)
            : companion.revoke(request.data.deviceId);
      parent.postMessage({ type: "result", id: request.data.id, ok: true, value });
    } catch (error) {
      parent.postMessage({ type: "result", id: request.data.id, ok: false, error: error instanceof Error ? error.message : "The companion failed." });
    }
  });

  try {
    companion = await startCompanion({
      dataDir,
      // The smoke test stays on this machine, so it never triggers a firewall prompt.
      ...(smoke ? { port: 0, bind: "127.0.0.1", urls: (p: number) => [`http://127.0.0.1:${p}`] } : { port: DEFAULT_COMPANION_PORT }),
      host: async () => hostClient(await hostPort(), readToken(hostData)),
    });
    parent.postMessage({ type: "ready", port: companion.port, urls: companion.urls });
  } catch (error) {
    const busy = error instanceof Error && "code" in error && error.code === "EADDRINUSE";
    parent.postMessage({
      type: "error",
      message: busy ? `Port ${DEFAULT_COMPANION_PORT} is in use by another program.` : error instanceof Error ? error.message : "Could not start phone access.",
    });
    process.exit(1);
  }
}

void run(port, companionDir, hostDir);
