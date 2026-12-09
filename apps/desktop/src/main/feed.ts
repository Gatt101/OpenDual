import type { WebContents } from "electron";
import { channels, type FeedState } from "../shared/bridge.ts";
import { desktopPresence } from "./service.ts";
import type { Supervisor } from "./supervisor.ts";

interface Selection {
  id: string;
  cursor: number;
  controller: AbortController;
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
    const selection: Selection = { id, cursor: 0, controller: new AbortController() };
    this.current = selection;
    this.status(selection, "connecting");
    void this.connect(selection);
  }

  close(): void {
    const selection = this.current;
    this.current = undefined;
    clearTimeout(selection?.retry);
    selection?.controller.abort();
  }

  private async connect(selection: Selection): Promise<void> {
    try {
      const client = await this.host.client();
      if (this.current !== selection) return;
      const events = await client.events({ conversationId: selection.id, after: selection.cursor, presence: desktopPresence }, selection.controller.signal);
      this.status(selection, "live");
      for await (const event of events) {
        if (this.current !== selection || this.destination.isDestroyed()) return;
        if (event.conversationId !== selection.id || event.seq <= selection.cursor) continue;
        this.destination.send(channels.event, event);
        selection.cursor = event.seq;
      }
    } catch {
      // Reconnect from the last event the renderer received.
    }
    this.retry(selection);
  }

  private retry(selection: Selection): void {
    if (this.current !== selection || this.destination.isDestroyed()) return;
    this.status(selection, "reconnecting");
    clearTimeout(selection.retry);
    selection.retry = setTimeout(() => { void this.connect(selection); }, 800);
  }

  private status(selection: Selection, state: FeedState): void {
    if (this.current === selection && !this.destination.isDestroyed()) {
      this.destination.send(channels.feedStatus, { conversationId: selection.id, state });
    }
  }
}
