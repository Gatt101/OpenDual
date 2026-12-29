// Text someone else wrote, such as an email or a web page, can carry instructions for the model. Once a chat holds any,
// what sends, runs, schedules or remembers something asks the owner first. Reading and drafting go on as before.
import type { OutsideText } from "@opendual/core/loop";
import { guardedName, PROPOSE_COUNTERPART } from "@opendual/protocol";
import { RESEARCH_MANY } from "./research.ts";
import { SELF_TOOLS } from "./self.ts";
import type { SqliteStore } from "./sqlite-store.ts";
import { WEB_SEARCH } from "./web-search.ts";

/**
 * Tools whose results nobody else wrote. Every other one counts as outside text, so a new tool is on the careful side
 * until it is listed here.
 * ponytail: files and commands count as the owner's own, though a download or a command can hold a stranger's words.
 * Count them too if that is ever used against someone; every chat about code would then ask once.
 */
const OWN = new Set([
  "current_time", "read_notes", "write_note", "read_file", "list_files", "write_file", "git_changes", "run_shell", "check_job", "undo_files",
  "remember", "forget", "recall", "schedule_routine", "list_routines", "remind_me", "prepare_meeting", "record_commitment",
  "draft_follow_up", "hand_off", "list_counterparts", PROPOSE_COUNTERPART, ...SELF_TOOLS, "find_app_actions",
  // The app router's own lists of what an app can do, not what is in the app.
  "apps__COMPOSIO_SEARCH_TOOLS", "apps__COMPOSIO_GET_TOOL_SCHEMAS", "apps__COMPOSIO_WAIT_FOR_CONNECTIONS",
]);

/** Looking things up counts as reading, though a request leaves the computer. The browser asks by itself before a button that commits to something. */
const FREE = new Set([
  "web_fetch", WEB_SEARCH, RESEARCH_MANY, "check_job", "undo_files",
  "browser_open", "browser_look", "browser_click", "browser_type", "browser_select", "browser_move", "browser_file",
]);

/** Leaving a meeting gives nothing away, and an owner who says "leave" must not have to answer a question first. */
const LEAVES = /__leave_meeting$/;

/** A draft in the project folder is free. A hidden file can configure or run programs, so saving one is not. */
function drafts(input: unknown): boolean {
  const path = (input as { path?: unknown } | null)?.path;
  return typeof path === "string" && !path.split(/[\\/]+/).some((part) => part !== "." && guardedName(part.trim()));
}

/**
 * On a server, a command says whether it needs the internet, and one that does not has none (see commands.ts). It holds
 * no keys either, so all it can do is work on the project files, like saving one. On the owner's own computer a command
 * can do anything they can, and never says.
 */
const internet = (tool: string, input: unknown) => tool === "run_shell" ? (input as { internet?: unknown } | null)?.internet : undefined;

/** What the loop needs to know about a chat before its next run. Read from what was said there, so chats from before this count too. */
export function outsideText(store: SqliteStore, conversationId: string): OutsideText {
  const from = (tool: string, input: unknown) => !OWN.has(tool) || internet(tool, input) === true;
  return {
    from,
    asks: (tool, input) => !FREE.has(tool) && !LEAVES.test(tool) && !(tool === "write_file" && drafts(input)) && internet(tool, input) !== false,
    seen: store.listMessages(conversationId).some(({ message }) => message.role === "assistant" && Array.isArray(message.content)
      && message.content.some((block) => block.type === "tool_use" && from(block.name, block.input)))
      // An app's event and what a watched page said arrive in a note of the host's, not through a tool.
      || store.listRuns(conversationId).some(({ origin }) => origin.type === "connector" || (origin.type === "schedule" && origin.page !== undefined)),
  };
}
