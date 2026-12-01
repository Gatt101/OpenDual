import type { WebContents } from "electron";
import { streamEventSchema } from "@opendual/protocol";
import { channels, type FeedState } from "../shared/bridge.ts";
import type { Supervisor } from "./supervisor.ts";

type FeedSocket = Awaited<ReturnType<Awaited<ReturnType<Supervisor["client"]>>["stream"]>>;

interface Selection {
  id: string;
  cursor: number;
  socket?: FeedSocket;
  retry?: ReturnType<typeof setTimeout>;
}

export class Feed {
  private readonly host: Supervisor;
  private readonly destination: WebContents;
  private current?: Selection;

  constructor(host: Supervisor, destination: WebContents) {
    this.host = host;
    this.destination = destination;
  }

  watch(id: string | null): void {
    if (this.current?.id === id) return;
    this.close();
    if (id === null) return;
    const selection: Selection = { id, cursor: 0 };
    this.current = selection;
    this.status(selection, "connecting");
    void this.connect(selection);
  }

  close(): void {
    const selection = this.current;
    this.current = undefined;
    clearTimeout(selection?.retry);
    selection?.socket?.terminate();
  }

  private async connect(selection: Selection): Promise<void> {
    try {
      const client = await this.host.client();
      if (this.current !== selection) return;
      const socket = await client.stream({ conversationId: selection.id, after: selection.cursor });
      socket.on("error", () => socket.terminate());
      if (this.current !== selection) {
        socket.terminate();
        return;
      }
      selection.socket = socket;
      socket.on("open", () => this.status(selection, "live"));
      socket.on("message", (raw) => {
        if (this.current !== selection || this.destination.isDestroyed()) return;
        try {
          const event = streamEventSchema.parse(JSON.parse(String(raw)));
          if (event.conversationId !== selection.id || event.seq <= selection.cursor) return;
          this.destination.send(channels.event, event);
          selection.cursor = event.seq;
        } catch {
          socket.terminate();
        }
      });
      socket.on("close", () => this.retry(selection));
    } catch {
      this.retry(selection);
    }
  }

  private retry(selection: Selection): void {
    if (this.current !== selection || this.destination.isDestroyed()) return;
    this.status(selection, "reconnecting");
    clearTimeout(selection.retry);
    selection.retry = setTimeout(() => { void this.connect(selection); }, 800);
  }

  private status(selection: Selection, state: FeedState): void {
    if (this.current === selection && !this.destination.isDestroyed()) {
      this.destination.send(channels.status, { conversationId: selection.id, state });
    }
  }
}
