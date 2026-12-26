import { endingText } from "./index.ts";
import type { Alert, Inbox } from "@opendual/protocol";

/** The name in "Priya <priya@example.com>", with the address, since anyone can call themselves Priya. */
export const senderOf = (from: string) => from.replace(/^"?([^"<]*?)"?\s*<([^<>]+)>$/, (_all, name: string, address: string) => name ? `${name} (${address})` : address);
/** How far the reply to an alert is. */
export const draftNote = ({ draft, drafted }: Pick<Alert, "draft" | "drafted">) => drafted ? "Reply drafted" : draft ? "Drafting a reply…" : undefined;

/** What became news between two looks at the Inbox: chats that now wait for the owner, and work that finished. One item per chat. */
export function newsSince(before: Inbox, now: Inbox) {
  const wasWaiting = new Set(before.active.filter(({ state }) => state === "waiting").map(({ conversationId }) => conversationId));
  const known = new Set(before.recent.map(({ runId }) => runId));
  const newest = Math.max(0, ...before.recent.map(({ finishedAt }) => finishedAt));
  // ponytail: a second question asked within one poll of answering the first is missed; compare approval ids if that matters.
  const waiting = now.active.filter(({ state, conversationId }) => state === "waiting" && !wasWaiting.has(conversationId))
    .map((item) => ({ ...item, what: "Needs approval", alert: undefined }));
  // The list is short, so deleting a chat brings older work back into it: that is not news. Neither is what the owner stopped.
  const finished = now.recent.filter(({ runId, finishedAt, outcome, live }) => !known.has(runId) && finishedAt >= newest && outcome !== "stopped" && !live)
    .map((item) => ({ ...item, what: endingText(item.outcome) }));
  // A pop-up says what happened, so its chat's own work finishing is no second one.
  const toldBefore = new Set(before.alerts?.map(({ id }) => id));
  // Like finished work, an older one that is back in the list is no news, nor is any when the last look could not know of them.
  const lastTold = Math.max(0, ...before.alerts?.map(({ at }) => at) ?? []);
  const alerts = (before.alerts && now.alerts || []).filter(({ id, seen, quiet, at }) => !toldBefore.has(id) && at >= lastTold && !seen && !quiet);
  const toldRuns = new Set(now.alerts?.map(({ runId }) => runId));
  return [...waiting, ...alerts.map((alert) => ({ ...alert, title: "", what: alert.text, alert })), ...finished.filter(({ runId }) => !toldRuns.has(runId)).map((item) => ({ ...item, alert: undefined }))]
    .filter((item, index, all) => all.findIndex(({ conversationId }) => conversationId === item.conversationId) === index)
    .map(({ counterpartId, conversationId, title, what, alert }) => ({ counterpartId, conversationId, text: alert ? what : `${what} · ${title}`, ...(alert && { alert }) }));
}
