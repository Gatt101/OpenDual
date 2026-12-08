import type { Approval, Conversation, Lane, Run, Settings, StreamEvent } from "@opendual/protocol";
import type { MessageParam } from "./types.ts";

export interface StoredMessage {
  id: number;
  runId: string;
  createdAt: number;
  message: MessageParam;
}

/** Storage operations for the host. A transaction's callback must complete synchronously. */
export interface Store {
  transaction<T>(write: () => T): T;
  listConversations(): Conversation[];
  getConversation(id: string): Conversation | undefined;
  createConversation(conversation: Conversation): void;

  listRuns(conversationId: string): Run[];
  getRun(id: string): Run | undefined;
  nextQueuedRun(conversationId: string, lane: Lane): Run | undefined;
  unfinishedRuns(): Run[];
  saveRun(run: Run): void;

  listMessages(conversationId: string): StoredMessage[];
  modelHistory(runId: string): MessageParam[];
  appendMessage(runId: string, createdAt: number, message: MessageParam): void;

  listApprovals(conversationId: string): Approval[];
  getApproval(id: string): Approval | undefined;
  pendingApprovals(runId: string): Approval[];
  saveApproval(approval: Approval): void;

  appendEvent(event: Omit<StreamEvent, "seq">): StreamEvent;
  listEvents(conversationId: string, after: number, limit: number, runId?: string): StreamEvent[];
  getSettings(): Settings | undefined;
  saveSettings(settings: Settings): void;
}
