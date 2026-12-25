// The process side of an Access: it faces the network, in a utility process of its own, so a bug there cannot reach the
// desktop's main process. It is controlled through process messages, never through a network port.
import { z } from "zod";

interface ParentPort {
  postMessage(value: unknown): void;
  on(event: "message", callback: (message: { data: unknown }) => void): void;
}

const answerSchema = z.object({ type: z.literal("answer"), id: z.string() }).and(
  z.union([z.object({ ok: z.literal(true), value: z.unknown() }), z.object({ ok: z.literal(false), error: z.string() })]),
);
/** Asks the desktop for something, such as its host's current port. */
export type Ask = (what: string, args?: unknown[], ms?: number) => Promise<unknown>;
export const portSchema = z.int().min(1).max(65_535);

export interface Worker<Service, Command> {
  start(options: { dataDir: string; hostData: string; smoke: boolean; ask: Ask }): Promise<Service>;
  /** What the desktop may ask of it. */
  command: z.ZodType<Command>;
  run(service: Service, command: Command): unknown;
  /** Why it could not start, in the owner's words. */
  problem(error: unknown): string;
}

export async function runWorker<Service extends { port: number; urls?: string[]; close(): Promise<void> }, Command>(worker: Worker<Service, Command>): Promise<void> {
  const parent = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;
  const [dataDir, hostData] = process.argv.slice(2);
  if (!parent || !dataDir || !hostData) throw new Error("This part of OpenDual requires a desktop session.");

  const asks = new Map<string, (answer: z.infer<typeof answerSchema>) => void>();
  let next = 0;
  const ask: Ask = (what, args = [], ms = 20_000) => new Promise((resolve, reject) => {
    const id = String(next++);
    const timer = setTimeout(() => {
      asks.delete(id);
      reject(new Error("The desktop did not answer."));
    }, ms);
    asks.set(id, (answer) => {
      clearTimeout(timer);
      if (answer.ok) resolve(answer.value);
      else reject(new Error(answer.error));
    });
    parent.postMessage({ type: "ask", id, what, args });
  });

  let service: Service | undefined;
  let closing = false;
  parent.on("message", ({ data }) => {
    if (data === "stop") {
      if (closing) return;
      closing = true;
      void (service?.close() ?? Promise.resolve()).then(() => process.exit(0), () => process.exit(1));
      return;
    }
    const answer = answerSchema.safeParse(data);
    if (answer.success) {
      asks.get(answer.data.id)?.(answer.data);
      asks.delete(answer.data.id);
      return;
    }
    const id = z.object({ id: z.string() }).safeParse(data).data?.id;
    const command = worker.command.safeParse(data);
    if (id === undefined || !command.success || !service) return;
    try {
      parent.postMessage({ type: "result", id, ok: true, value: worker.run(service, command.data) });
    } catch (error) {
      parent.postMessage({ type: "result", id, ok: false, error: error instanceof Error ? error.message : "That did not work." });
    }
  });

  try {
    service = await worker.start({ dataDir, hostData, smoke: process.argv.includes("--smoke-test"), ask });
    parent.postMessage({ type: "ready", port: service.port, urls: service.urls });
  } catch (error) {
    parent.postMessage({ type: "error", message: worker.problem(error) });
    process.exit(1);
  }
}
