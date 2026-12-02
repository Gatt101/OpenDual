// The phone's side of the companion protocol. Portable: it uses only fetch, WebSocket, AbortController and timers,
// which React Native and Node 24 both provide, so the phone app and the tests run the same code.
import type { StreamEvent } from "@opendual/protocol";
import {
  companionResponseSchema, companionResults, streamFrameSchema, type CompanionOp, type CompanionRequest,
} from "@opendual/protocol/companion";
import { envelopeSchema, newId, open, seal, type Pairing, type Random } from "@opendual/secure-channel";
import type { z } from "zod";

/**
 * A failed call. `outcomeUnknown` means the request may have taken effect anyway (a timeout, an unsealed answer to
 * a request the companion may already have run, or a successful answer this app could not read): re-read the
 * conversation instead of sending it again.
 */
export class CompanionError extends Error {
  readonly status: number;
  readonly outcomeUnknown: boolean;
  constructor(status: number, message: string, outcomeUnknown = false) {
    super(message);
    this.name = "CompanionError";
    this.status = status;
    this.outcomeUnknown = outcomeUnknown;
  }
}

/** The companion closes a stream with this code when the device is not (or no longer) paired. */
export const UNPAIRED_CLOSE = 4401;

/** `op` is written separately so TypeScript infers the operation from it, and with it the arguments and result. */
export type CallInput<K extends CompanionOp> = { op: K } & Omit<Extract<CompanionRequest, { op: K }>, "t" | "id" | "op">;
export type CallResult<K extends CompanionOp> = z.infer<(typeof companionResults)[K]>;

export interface ClientOptions {
  pairing: Pairing;
  random: Random;
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  now?: () => number;
  /** Per address tried, covering the whole answer. */
  timeoutMs?: number;
}

export interface StreamHandlers {
  onEvent(event: StreamEvent): void;
  /** The stream was accepted: still open shortly after the open request went out. */
  onOpen?(): void;
  /** The stream ended: closed by either side, dropped, or a frame failed its checks. */
  onClose(code: number, reason: string): void;
}

const plainMessage = (status: number): string => {
  if (status === 401) return "This phone is no longer paired with OpenDual. Pair it again from the desktop.";
  if (status === 409) return "OpenDual could not confirm that request. Check that this phone's clock is set automatically, then check the conversation before trying again.";
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  return "OpenDual could not complete that request.";
};

const ACCEPTED_AFTER_MS = 700;

export function companionClient(options: ClientOptions) {
  const { pairing, random } = options;
  const fetcher = options.fetch ?? globalThis.fetch;
  const Socket = options.WebSocket ?? globalThis.WebSocket;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 8000;
  let preferred = 0; // the address that last answered, tried first

  const order = () => pairing.urls.map((_, index) => (preferred + index) % pairing.urls.length);

  async function call<K extends CompanionOp>(input: CallInput<K>): Promise<CallResult<K>> {
    const id = newId(random);
    // One sealed body for every address tried: if an earlier attempt did arrive, the replay guard turns the
    // later one away, so a request never runs twice.
    const body = JSON.stringify(seal(pairing.key, pairing.deviceId, "request", { ...input, t: now(), id }, random));
    let reached = false;
    for (const index of order()) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let status: number;
      let json: unknown;
      try {
        const response = await fetcher(`${pairing.urls[index]}/v1/call`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body, signal: controller.signal,
        });
        status = response.status;
        json = await response.json(); // inside the timeout too: a stalled body must not hang the call
      } catch {
        // Unreachable, timed out, or cut off mid-answer. Anything past the connect may have arrived.
        if (controller.signal.aborted) reached = true;
        continue;
      } finally {
        clearTimeout(timer);
      }
      preferred = index;
      if (status !== 200) throw new CompanionError(status, plainMessage(status), status === 409 || reached);
      let reply;
      try {
        reply = companionResponseSchema.parse(open(pairing.key, envelopeSchema.parse(json), "response"));
      } catch {
        throw new CompanionError(502, "OpenDual sent an answer this phone could not verify.", true);
      }
      if (reply.re !== id) throw new CompanionError(502, "OpenDual sent an answer to a different request.", true);
      if (!reply.ok) throw new CompanionError(reply.status, reply.error);
      const parsed = companionResults[input.op].safeParse(reply.value);
      // It ran: only the answer is unreadable (perhaps a newer desktop). Never let the app send it again blindly.
      if (!parsed.success) throw new CompanionError(502, "OpenDual sent an answer this app does not understand. Update the app.", true);
      return parsed.data as CallResult<K>;
    }
    throw new CompanionError(0, reached
      ? "OpenDual did not answer in time. Check the conversation before trying again."
      : "Cannot reach OpenDual. Make sure this phone is on the same network as the computer, and phone access is on.", reached);
  }

  /** Opens a live stream of a conversation's events after `after`. Close it with the returned function. */
  function stream(conversationId: string, after: number, handlers: StreamHandlers): () => void {
    const index = preferred;
    const socket = new Socket(pairing.urls[index]!.replace(/^http:/, "ws:") + "/v1/stream");
    const openId = newId(random);
    let expected = 0;
    let ended = false;
    let connected = false;
    let accepted: ReturnType<typeof setTimeout> | undefined;
    const end = (code: number, reason: string) => {
      if (ended) return;
      ended = true;
      clearTimeout(accepted);
      // Never connected at all: try the next address next time (for example, the phone moved to its tailnet).
      if (!connected && pairing.urls.length > 1 && preferred === index) preferred = (index + 1) % pairing.urls.length;
      handlers.onClose(code, reason);
    };
    socket.addEventListener("open", () => {
      connected = true;
      socket.send(JSON.stringify(seal(pairing.key, pairing.deviceId, "stream-open", { t: now(), id: openId, conversationId, after }, random)));
      // The companion closes a refused stream at once; one still open a moment later was accepted.
      accepted = setTimeout(() => { if (!ended) handlers.onOpen?.(); }, ACCEPTED_AFTER_MS);
    });
    socket.addEventListener("message", (message: MessageEvent) => {
      if (ended) return;
      try {
        const frame = streamFrameSchema.parse(open(pairing.key, envelopeSchema.parse(JSON.parse(String(message.data))), "frame"));
        // Frames answer this stream only, and arrive counted without gaps; anything else is dropped or forged.
        if (frame.re !== openId || frame.s !== expected) throw new Error("out of order");
        expected += 1;
        handlers.onEvent(frame.event);
      } catch {
        socket.close();
        end(4400, "OpenDual sent a stream message this phone could not verify.");
      }
    });
    socket.addEventListener("close", (event: CloseEvent) => end(event.code, event.reason));
    socket.addEventListener("error", () => end(1006, "The connection to OpenDual dropped."));
    return () => {
      ended = true;
      clearTimeout(accepted);
      socket.close();
    };
  }

  return { call, stream };
}

export type CompanionClient = ReturnType<typeof companionClient>;
