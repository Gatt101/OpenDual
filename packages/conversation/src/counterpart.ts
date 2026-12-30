// How a counterpart and what it asks for read in words and colour, the same on the desktop and the phone.
import { counterpartProposalSchema, PROPOSE_COUNTERPART, traitLines, type Activity, type Approval, type CounterpartProfile, type CounterpartProposal, type Inbox, type Usage } from "@opendual/protocol";
import { catalogApps } from "@opendual/protocol/app-catalog";
import { approvalInput, words } from "./text.ts";

export type Color = NonNullable<CounterpartProfile["color"]>;
export const palette: Record<Color, string> = {
  sky: "#7cc4ff", coral: "#ff9a86", lilac: "#c9a7ff", lime: "#c8f169", amber: "#f5c451",
};
const byTemplate: Record<string, Color> = { personal: "coral", "senior-developer": "sky", researcher: "lilac", custom: "amber",
  "code-reviewer": "sky", "bug-investigator": "coral", "test-writer": "lime", "status-reporter": "amber", "ticket-organizer": "sky", "meeting-follow-up": "lilac",
  "research-analyst": "lilac", "inbox-sorter": "coral", "weekly-planner": "lime", "account-researcher": "sky", "outreach-writer": "amber", "feedback-organizer": "coral",
};

export type ColorProfile = { color?: CounterpartProfile["color"]; templateId?: string };

/** The counterpart's signature colour: chosen, else its template's, so older profiles still get one. */
export function colorKey(profile: ColorProfile | undefined): Color {
  return profile?.color ?? byTemplate[profile?.templateId ?? ""] ?? "lilac";
}
export const colorOf = (profile: ColorProfile | undefined): string => palette[colorKey(profile)];

/** One line on what a counterpart is doing: waiting on the owner beats working beats idle. */
export function statusOf(id: string, activity: Activity[]): { text: string; tone: "waiting" | "working" | "idle" } {
  const mine = activity.filter((item) => item.counterpartId === id);
  const waiting = mine.find((item) => item.state === "waiting");
  if (waiting) return { text: "Waiting for your approval", tone: "waiting" };
  const working = mine.find((item) => item.state === "working");
  if (working) return { text: `Working on ${working.title}`, tone: "working" };
  return { text: "Ready", tone: "idle" };
}

/** Whether the last thing a bot finished went well. */
// ponytail: the Inbox leaves out work one bot did for another, so that is judged by the bot's own last job; add its outcome there if it matters.
export function endedWell(id: string, recent: Inbox["recent"]): boolean {
  return recent.filter((item) => item.counterpartId === id).toSorted((left, right) => right.finishedAt - left.finishedAt)[0]?.outcome === "done";
}

const PREVIEW_LINES = 40;
/** Direction-control characters shown as escapes, so file content cannot hide text in the preview. */
const visible = (text: string) => text.replace(/\p{Bidi_Control}/gu, (character) => "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"));

const count = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
/** What a bot used, in one line. */
export function usageText({ messages, inputTokens, outputTokens }: Usage): string {
  if (!messages && !inputTokens && !outputTokens) return "Not used yet.";
  return `${count.format(messages)} ${messages === 1 ? "message" : "messages"} · ${count.format(inputTokens)} tokens read · ${count.format(outputTokens)} written`;
}

/** An app's name from its slug. One that is not in the catalog reads by rule: "some_app" is "Some App". */
export const appName = (slug: string): string => catalogApps.get(slug)?.name ?? slug.replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());

/** The host adds an account's id only when the app has another account and this one has no name of its own. */
const ACCOUNT_ID = / \[([^\]\s]+)\]$/;

/** The app and account an approval acts on: the id is there only when nothing else tells two accounts apart. */
export function approvalApp({ tool, input }: Pick<Approval, "tool" | "input">): { slug: string; name: string; accountId?: string } | undefined {
  const account = (input as { account?: unknown } | null)?.account;
  if ((tool !== "act_in_app" && tool !== "read_from_app") || typeof account !== "string") return undefined;
  const slug = account.split(" ")[0]!;
  const accountId = ACCOUNT_ID.exec(account)?.[1];
  return { slug, name: visible(appName(slug)), ...(accountId && { accountId }) };
}

/** "send email in Gmail (Work)" for an action a counterpart runs in a connected app. */
export function appAction(value: unknown): string {
  const input = value as { account?: unknown; action?: unknown } | null;
  const [slug = "", ...label] = typeof input?.account === "string" ? input.account.replace(ACCOUNT_ID, "").split(" ") : [];
  const account = slug ? visible([appName(slug), ...label].join(" ")) : "a connected app";
  if (typeof input?.action !== "string") return `an action in ${account}`;
  // GMAIL_SEND_EMAIL in gmail reads as "send email".
  const app = slug.toUpperCase();
  const name = visible(input.action);
  return `${words(name.startsWith(`${app}_`) ? name.slice(app.length + 1) : name).toLowerCase()} in ${account}`;
}
/** The site a web address opens, or the address itself when it cannot be read. */
export function siteOf(value: unknown): string {
  const url = (value as { url?: unknown } | null)?.url;
  if (typeof url !== "string") return "a web page";
  try {
    return new URL(url).hostname; // the phone's URL has no canParse
  } catch {
    return visible(url.slice(0, 80));
  }
}

/** What "Allow all for this session" covers, on every approval card that offers it. */
export const ALLOW_ALL_NOTE = "In this chat, everything then runs without asking, also sending, deleting and paying through an app. It ends after 24 hours, when you press Stop while the bot works, change the bot, or restart OpenDual. Sign-ins, browser purchases and promises still ask.";

const asks: Record<string, string> = {
  schedule_routine: "schedule a routine", remind_me: "set a reminder", prepare_meeting: "prepare for a meeting", record_commitment: "record a promise",
  draft_follow_up: "draft a follow-up", write_note: "save a note", watch_page: "watch a page", undo_files: "put project files back",
};
const clip = (text: string, most: number) => text.length > most ? `${text.slice(0, most)}…` : text;
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const commandOf = ({ tool, input }: Pick<Approval, "tool" | "input">): string | undefined => {
  const command = (input as { command?: unknown } | null)?.command;
  return tool === "run_shell" && typeof command === "string" ? visible(command) : undefined;
};

/** A sentence for what is asked: "Atlas wants to write REVIEW.md". */
export function approvalTitle(approval: Approval, fallback = "OpenDual"): string {
  const who = approval.counterpart?.name ?? fallback;
  const input = approval.input as { path?: unknown } | null;
  const path = typeof input?.path === "string" ? visible(input.path) : undefined;
  if (approval.tool === "write_file") return `${who} wants to write ${path ?? "a file"}`;
  if (approval.tool === "remember") return `${who} wants to remember a fact`;
  if (approval.tool === "forget") return `${who} wants to forget a fact`;
  if (approval.tool === "act_in_app" || approval.tool === "read_from_app") return `${who} wants to ${appAction(approval.input)}`;
  if (approval.tool === "browser_confirm" || approval.tool === "browser_sign_in") {
    const { button, site } = approval.input as { button?: unknown; site?: unknown };
    const place = typeof site === "string" ? visible(site) : "a website";
    return approval.tool === "browser_confirm" ? `${who} wants to press “${typeof button === "string" ? visible(button) : "a button"}” on ${place}` : `${who} needs you on ${place}`;
  }
  if (approval.tool === "web_search") return `${who} wants to search the web`;
  if (approval.tool === "research_many") return `${who} wants to research several things on the web`;
  if (approval.tool === "web_fetch") return `${who} wants to open a page on ${siteOf(approval.input)}`;
  if (approval.tool === PROPOSE_COUNTERPART) {
    const proposed = approval.choice?.name ?? (approval.input as { name?: unknown } | null)?.name;
    return `${who} wants to create a new Dual${typeof proposed === "string" ? `, ${visible(proposed)}` : ""}`;
  }
  const command = commandOf(approval);
  if (command) return `${who} wants to run ${clip(oneLine(command), 80)}`;
  if (Object.hasOwn(asks, approval.tool)) return `${who} wants to ${asks[approval.tool]}`;
  // A connected server's tool is "server__tool".
  const [, server, tool] = /^(.+?)__(.+)$/.exec(approval.tool) ?? [];
  if (server && tool) return `${who} wants to ${words(tool).toLowerCase()} in ${appName(server)}`;
  return `${who} wants to use ${words(approval.tool).toLowerCase()}`;
}

/** The same without who asks, for a card that already says it: "Create email draft in Gmail". */
export function approvalAsk(approval: Approval, fallback = "OpenDual"): string {
  const ask = approvalTitle(approval, fallback).replace(`${approval.counterpart?.name ?? fallback} wants to `, "");
  return ask.charAt(0).toUpperCase() + ask.slice(1);
}

/** Roles from before jobs had playbooks. The proposal itself is all they follow, as with a custom one. */
const withoutPlaybook = ["custom", "personal", "senior-developer", "researcher"];

/** Where a proposed bot's instructions come from and where it goes: both take effect, so every approval card shows them. */
export function proposalFacts({ templateId, area }: Pick<CounterpartProposal, "templateId" | "area">): { label: string; text: string }[] {
  return [
    ...(withoutPlaybook.includes(templateId) ? [] : [{ label: "Follows", text: `OpenDual's ${templateId.replaceAll("-", " ")} instructions` }]),
    ...(area ? [{ label: "Area", text: area }] : []),
  ];
}

const isFields = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const fieldNames: Record<string, string> = { recipient_email: "To", body: "Message", message_body: "Message" };
const isEmpty = (value: unknown) => value === null || value === "" || (typeof value === "object" && !Object.keys(value).length);
function fieldText(value: unknown): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value) && value.every((item) => typeof item !== "object")) return visible(value.join(", "));
  return typeof value === "object" ? approvalInput(value) : visible(String(value));
}

/** What is asked as labelled lines, "To: sam@example.com", or undefined when the request reads better as its preview. Only empty values are left out. */
export function approvalFields(approval: Approval, account?: string): { label: string; text: string }[] | undefined {
  if (approvalPreview(approval).kind !== "json" || !isFields(approval.input)) return undefined;
  const app = approvalApp(approval);
  const fields = app ? approval.input.arguments ?? {} : approval.input;
  if (!isFields(fields)) return undefined;
  return [
    ...(app?.accountId ? [{ label: "Account", text: account ?? `Account ${visible(app.accountId.slice(-4))}` }] : []),
    ...Object.entries(fields).filter(([, value]) => !isEmpty(value))
      .map(([key, value]) => ({ label: Object.hasOwn(fieldNames, key) ? fieldNames[key]! : visible(words(key)), text: fieldText(value) })),
  ];
}

const LINE_FIELDS = 4;
const LINE_CHARS = 80;
const LABEL_CHARS = 30;
/** Who gets it, and from which account. The bot picks the order of fields, so these come first and are never the ones left out. */
const GOES_TO = /^(?:to|cc|bcc|account)$|^(?:to|cc|bcc)[ _]|recipient|attendee|invitee|channel|chat[ _]?id|share|email/i;

/**
 * What is asked, as short as it can be said: a question and the one line that matters. A command is always whole.
 * Anything left out of the line shows as "…" or "+2 more". Who gets it comes first, then short values, then long texts.
 */
export function approvalShort(approval: Approval, fallback?: string, account?: string): { ask: string; line: string; command: boolean } {
  const command = commandOf(approval);
  if (command) {
    const { internet, background } = approval.input as { internet?: unknown; background?: unknown };
    return { ask: `Run this command${background === true ? " in the background" : ""}${internet === true ? " with internet access" : ""}?`, line: command, command: true };
  }
  const title = approvalAsk(approval, fallback);
  const ask = title === approvalTitle(approval, fallback) ? title : `${title}?`;
  const preview = approvalPreview(approval);
  if (preview.kind === "text") return { ask, line: preview.lines.join("\n"), command: false };
  if (preview.kind === "diff") {
    const count = (sign: string) => preview.lines.slice(1).filter((line) => line.startsWith(`${sign} `)).length;
    const [added, removed] = [count("+"), count("-")];
    const lines = `${added}${preview.more ? "+" : ""} ${added === 1 && !preview.more ? "line" : "lines"}`;
    return { ask, line: [removed ? `${lines} in, ${removed}${preview.more ? "+" : ""} out` : lines, approval.counterpart?.workspace && `in ${visible(approval.counterpart.workspace)}`].filter(Boolean).join(" · "), command: false };
  }
  const fields = approvalFields(approval, account) ?? [{ label: "", text: preview.lines.join(" ") }];
  if (fields.length === 1) return { ask, line: clip(oneLine(fields[0]!.text), 3 * LINE_CHARS), command: false };
  const rank = ({ label, text }: { label: string; text: string }) => GOES_TO.test(label) ? 0 : text.length > LINE_CHARS ? 2 : 1;
  const sorted = [...fields].sort((left, right) => rank(left) - rank(right));
  const most = Math.max(LINE_FIELDS, fields.filter((field) => !rank(field)).length);
  const left = sorted.length - most;
  return { ask, line: [...sorted.slice(0, most).map(({ label, text }) => `${clip(oneLine(label), LABEL_CHARS)}: ${clip(oneLine(text), LINE_CHARS)}`), ...(left > 0 ? [`+${left} more`] : [])].join(" · "), command: false };
}

type Edit = { find: string; replace: string };
const isEdit = (item: unknown): item is Edit => typeof (item as Edit | null)?.find === "string" && typeof (item as Edit).replace === "string";

/** A file write reads as the lines it adds, a proposed Dual in words, and anything else as its full input. */
export function approvalPreview(approval: Approval): { kind: "diff" | "text" | "json"; lines: string[]; more: number } {
  const input = approval.input as { path?: unknown; content?: unknown; edits?: unknown } | null;
  if (approval.tool === "write_file" && typeof input?.path === "string" && typeof input.content === "string") {
    const lines = visible(input.content).split("\n");
    return { kind: "diff", lines: [`+++ ${visible(input.path)}`, ...lines.slice(0, PREVIEW_LINES).map((line) => `+ ${line}`)], more: Math.max(0, lines.length - PREVIEW_LINES) };
  }
  const edits = approval.tool === "write_file" && typeof input?.path === "string" && Array.isArray(input.edits) && input.edits.every(isEdit) ? input.edits : undefined;
  if (edits?.length) {
    const lines = edits.flatMap(({ find, replace }, index) => [
      ...(index ? ["", ""] : []), ...visible(find).split("\n").map((line) => `- ${line}`), ...visible(replace).split("\n").map((line) => `+ ${line}`)]);
    return { kind: "diff", lines: [`+++ ${visible(input!.path as string)}`, ...lines.slice(0, PREVIEW_LINES)], more: Math.max(0, lines.length - PREVIEW_LINES) };
  }
  const said = approval.tool === "browser_confirm" ? (input as { summary?: unknown } | null)?.summary : approval.tool === "browser_sign_in" ? (input as { reason?: unknown } | null)?.reason : undefined;
  if (typeof said === "string") return { kind: "text", lines: visible(said).split("\n"), more: 0 };
  const proposal = approval.tool === PROPOSE_COUNTERPART ? counterpartProposalSchema.safeParse(approval.input).data : undefined;
  if (proposal) {
    const lines = [
      `Role: ${proposal.role}`, ...proposalFacts(proposal).map(({ label, text }) => `${label}: ${text}`), `Style: ${[proposal.style, ...traitLines(proposal.traits)].join(" ")}`, "Handles:", ...proposal.responsibilities.map((item) => `- ${item}`),
      ...(proposal.routines.length ? ["Automations, created paused:", ...proposal.routines.map(({ name, cron, prompt }) => `- ${name} (schedule ${cron}): ${prompt}`)] : []),
      ...(approval.status === "pending" ? ["", "Approving here creates it with no access to apps, files or the web. To choose what it may use, answer in the desktop app, or turn things on later in its Abilities."] : []),
    ];
    return { kind: "text", lines: lines.flatMap((line) => visible(line).split("\n")), more: 0 };
  }
  return { kind: "json", lines: approvalInput(approval.input).split("\n"), more: 0 };
}
