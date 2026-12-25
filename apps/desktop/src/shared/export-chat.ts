// One chat as a Markdown file the owner can read anywhere: who said what, and when.
import type { Conversation } from "@opendual/protocol";
import type { ConversationState } from "@opendual/protocol/companion";
import { automatedRequest, endingText } from "@opendual/conversation";

/** What the host adds for the model inside a request. It is never shown as the owner's words. */
const HOST_NOTE = "[Note from the OpenDual host";

const quoted = (text: string) => text.split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");

/** `name` is the bot's. Times are in this computer's zone unless another is given. */
export function chatMarkdown(chat: Pick<Conversation, "title" | "createdAt">, name: string, { messages, runs }: Pick<ConversationState, "messages" | "runs">, timeZone?: string): string {
  const time = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone });
  const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
  const parts = [`# ${oneLine(chat.title)}`, `Chat with ${oneLine(name)}, started ${time.format(chat.createdAt)}`];
  messages.forEach((message, index) => {
    const run = runs.find(({ id }) => id === message.runId);
    const automated = run && message.role === "user" ? automatedRequest(run.origin, message.text) : undefined;
    if (automated) parts.push(quoted(`${automated} · ${time.format(message.createdAt)}`));
    else if (message.role === "assistant" || !message.text.trimStart().startsWith(HOST_NOTE)) {
      parts.push(`**${message.role === "user" ? "You" : oneLine(name)}** · ${time.format(message.createdAt)}`);
      if (message.text) parts.push(message.text);
      if (message.attachments?.length) parts.push(`Attached: ${message.attachments.map((item) => oneLine(item.name)).join(", ")}`);
    }
    // Why a request has no answer, after the last thing said in it.
    if (!run || messages[index + 1]?.runId === run.id) return;
    if (run.status !== "finished") parts.push(quoted("Still working when this was saved"));
    else if (run.outcome !== "done") parts.push(quoted(endingText(run.outcome)));
  });
  return `${parts.join("\n\n")}\n`;
}

/** A file name from the chat's title that every system accepts. */
export const chatFileName = (title: string): string =>
  `${title.replace(/[<>:"/\\|?*\p{C}]+/gu, " ").replace(/\s+/g, " ").slice(0, 80).replace(/^[. ]+|[. ]+$/g, "") || "Chat"}.md`;
