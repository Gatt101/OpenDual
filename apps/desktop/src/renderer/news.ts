import { endingText } from "@opendual/conversation";
import type { Inbox } from "@opendual/protocol";

/** What became news between two looks at the Inbox: chats that now wait for the owner, and work that finished. One item per chat. */
export function newsSince(before: Inbox, now: Inbox) {
  const wasWaiting = new Set(before.active.filter(({ state }) => state === "waiting").map(({ conversationId }) => conversationId));
  const known = new Set(before.recent.map(({ runId }) => runId));
  const newest = Math.max(0, ...before.recent.map(({ finishedAt }) => finishedAt));
  // ponytail: a second question asked within one poll of answering the first is missed; compare approval ids if that matters.
  const waiting = now.active.filter(({ state, conversationId }) => state === "waiting" && !wasWaiting.has(conversationId))
    .map((item) => ({ ...item, what: "Needs approval" }));
  // The list is short, so deleting a chat brings older work back into it: that is not news. Neither is what the owner stopped.
  const finished = now.recent.filter(({ runId, finishedAt, outcome, live }) => !known.has(runId) && finishedAt >= newest && outcome !== "stopped" && !live)
    .map((item) => ({ ...item, what: endingText(item.outcome) }));
  return [...waiting, ...finished]
    .filter((item, index, all) => all.findIndex(({ conversationId }) => conversationId === item.conversationId) === index)
    .map(({ counterpartId, conversationId, title, what }) => ({ counterpartId, conversationId, text: `${what} · ${title}` }));
}
