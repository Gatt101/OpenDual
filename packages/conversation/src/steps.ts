// What a bot did, in words: its steps in a chat and its action history, the same on the desktop and the phone.
import { ASK_TEAM, PROPOSE_COUNTERPART, type Approval, type AuditEntry, type StreamEvent, type TeamPart } from "@opendual/protocol";
import { CONNECT_APP, connectChoices, type Connectable } from "@opendual/protocol/connect";
import { appAction, approvalTitle, siteOf } from "./counterpart.ts";
import { words } from "./text.ts";

function pathOf(input: unknown): string | undefined {
  const path = (input as { path?: unknown } | null)?.path;
  return typeof path === "string" && path ? path : undefined;
}

const verbs: Record<string, (path: string | undefined, input: unknown) => string> = {
  list_files: (path) => path ? `Listed ${path}` : "Listed project files",
  git_changes: () => "Read the code changes",
  read_file: (path, input) => (input as { search?: unknown } | null)?.search ? `Searched ${!path || path === "." ? "project files" : path}` : `Read ${path ?? "a file"}`,
  write_file: (path, input) => `${(input as { edits?: unknown } | null)?.edits ? "Edited" : "Wrote"} ${path ?? "a file"}`,
  remember: () => "Saved a fact to memory",
  forget: () => "Forgot a fact",
  recall: () => "Searched its memory",
  current_time: () => "Checked the time",
  web_search: () => "Searched the web",
  research_many: (_path, input) => { const { things } = (input ?? {}) as { things?: unknown }; return `Researched ${Array.isArray(things) ? `${things.length} things` : "several things"} side by side`; },
  [ASK_TEAM]: (_path, input) => { const { parts } = (input ?? {}) as { parts?: unknown }; return `Asked ${Array.isArray(parts) ? [...new Set(parts.map((part: { bot?: unknown } | null) => String(part?.bot ?? "a bot")))].join(" and ") : "other bots"}`; },
  web_fetch: (_path, input) => `Opened a page on ${siteOf(input)}`,
  browser_open: (_path, input) => `Opened ${siteOf(input)} in its browser`,
  browser_look: () => "Read a page in its browser",
  browser_click: () => "Clicked on a page",
  browser_type: () => "Typed on a page",
  browser_select: () => "Chose from a list on a page",
  browser_move: () => "Moved around a page",
  browser_file: (_path, input) => `Read ${words(String((input as { name?: unknown } | null)?.name ?? "a file"))} from its downloads`,
  browser_confirm: (_path, input) => `Pressed “${words(String((input as { button?: unknown } | null)?.button ?? "a button"))}”`,
  browser_sign_in: () => "Asked you to use its browser",
  find_app_actions: () => "Looked up what it can do in an app",
  read_from_app: (_path, input) => `Used an app: ${appAction(input)}`,
  act_in_app: (_path, input) => `Used an app: ${appAction(input)}`,
  write_note: () => "Saved a note",
  read_notes: () => "Read your notes",
  watch_page: (_path, input) => `Started watching ${siteOf(input)}`,
  schedule_routine: () => "Scheduled a routine",
  remind_me: () => "Set a reminder",
  prepare_meeting: () => "Scheduled meeting prep",
  record_commitment: () => "Recorded a promise",
  run_shell: (_path, input) => (input as { background?: unknown } | null)?.background === true ? "Started work in the background" : "Ran a command",
  undo_files: (_path, input) => (input as { copy?: unknown } | null)?.copy ? "Put project files back" : "Looked at earlier versions of the project",
  check_job: (_path, input) => (input as { stop?: unknown } | null)?.stop === true ? "Stopped work in the background" : "Checked on work in the background",
  connect_app: (_path, input) => { const { found } = connectChoices(input); return found.length ? `Offered to connect ${found.map((item) => item.kind === "app" ? item.app.name : item.server.title).join(", ")}` : "Looked for an app to connect"; },
  opendual_status: () => "Checked OpenDual",
  opendual_help: () => "Read OpenDual's guide",
};

/** One tool call in plain words: "Wrote reports/week.md". */
export const stepLabel = (tool: string, input: unknown): string =>
  (Object.hasOwn(verbs, tool) ? verbs[tool] : undefined)?.(pathOf(input), input) ?? words(tool);

const ran = ({ result }: AuditEntry) => result === "allowed" || result === "approved";

/** "Wrote reports/week.md" for something it did, "Not done: Dev wants to write reports/week.md" for something it did not get to do. */
export function auditTitle(entry: AuditEntry, name: string): string {
  if (ran(entry)) return stepLabel(entry.tool, entry.input);
  return `Not done: ${approvalTitle({ tool: entry.tool, input: entry.input } as Parameters<typeof approvalTitle>[0], name)}`;
}

/** Who or what decided, and how it ended. */
export function auditNote(entry: AuditEntry): { text: string; warn: boolean } {
  const decided: Record<string, string> = {
    allowed: entry.grant ? `You allowed this in ${entry.grant}` : "Allowed by your approval rules", approved: "You approved it",
    rejected: "You declined it", expired: "You did not answer in time", denied: "Your approval rules do not allow it", stopped: "Stopped before you answered",
  };
  const text = decided[entry.result] ?? entry.result;
  if (!ran(entry)) return { text, warn: true };
  if (entry.outcome === "done") return { text, warn: false };
  return { text: `${text} · ${entry.outcome === "failed" ? "It failed" : "It may not have finished"}`, warn: true };
}
const started: Record<string, string> = { schedule: "Automation", connector: "App event", hand_off: "Live conversation", team: "Another bot", job: "Background work" };
/** What started it, when that was not the owner. */
export const auditOrigin = ({ origin }: AuditEntry): string | undefined => started[origin];

export interface Step {
  id: string;
  label: string;
  detail?: string;
  state: "running" | "done" | "failed" | "asking" | "declined";
}

/** What the counterpart did in one run, in order: each tool call, with its outcome. */
export function workSteps(events: readonly StreamEvent[], runId: string, waiting = false): Step[] {
  const steps = new Map<string, Step>();
  for (const { runId: owner, data } of events) {
    if (owner !== runId || data.type !== "harness.event") continue;
    const item = data.event;
    if (item.type === "tool.call") {
      steps.set(item.callId, { id: item.callId, label: stepLabel(item.tool, item.input), state: "running" });
    } else if (item.type === "policy.decision") {
      const step = steps.get(item.callId);
      if (!step) continue;
      if (item.result !== "approved" && item.result !== "allowed") { step.state = "declined"; step.detail = words(item.result); }
    } else if (item.type === "tool.result") {
      const step = steps.get(item.callId);
      if (step && step.state !== "declined") step.state = item.isError ? "failed" : "done";
    }
  }
  const list = [...steps.values()];
  // The policy event comes only after the owner answers, so a pending approval marks the call still running.
  const last = list.findLast(({ state }) => state === "running");
  if (waiting && last) last.state = "asking";
  return list;
}

/** The steps in a few words: "5 steps · read 2 files". */
export function stepsSummary(steps: readonly Step[]): string {
  const reads = steps.filter(({ label }) => label.startsWith("Read ")).length;
  const parts = [`${steps.length} ${steps.length === 1 ? "step" : "steps"}`];
  if (reads) parts.push(`read ${reads} ${reads === 1 ? "file" : "files"}`);
  if (steps.some(({ state }) => state === "asking")) parts.push("waiting for you");
  return parts.join(" · ");
}

export interface GroupedStep {
  id: string;
  label: string;
  rawLabel: string;
  count: number;
  detail?: string;
  state: Step["state"];
}

/** Hide internal connector account aliases (such as `gmail_name-name`) in the compact step list. */
export function compactStepLabel(label: string): string {
  return label
    .replace(/\s+\[[a-z0-9]+_[a-z0-9-]+\]/gi, "")
    .replace(/\s+in\s+[a-z0-9]+_[a-z0-9-]+/gi, "")
    .replace(/\s+\([a-z0-9]+_[a-z0-9-]+\)/gi, "")
    .trim();
}

/** An answered approval in one line: "Approved: create email draft in gmail". */
export function approvalRecord(approval: Approval, name?: string): string {
  const title = approvalTitle(approval, name);
  const asked = title.replace(`${approval.counterpart?.name ?? name ?? "OpenDual"} wants to `, "");
  return `${words(approval.status)}: ${approval.tool === "act_in_app" || approval.tool === "read_from_app" ? compactStepLabel(asked) : asked}`;
}

/** Whether an approval is over and needs only a line. A bot that was created keeps its card, which says what it may use. */
export const isSettled = ({ status, tool }: Approval): boolean => status !== "pending" && !(tool === PROPOSE_COUNTERPART && status === "approved");

/** Group identical repeated steps: "Searched Gmail, 3 times". */
export function groupSteps(steps: readonly Step[]): GroupedStep[] {
  const groups: GroupedStep[] = [];
  for (const step of steps) {
    const label = compactStepLabel(step.label);
    const existing = groups.find((g) => g.label === label && g.state === step.state && g.detail === step.detail);
    if (existing) {
      existing.count += 1;
    } else {
      groups.push({ id: step.id, label, rawLabel: step.label, count: 1, detail: step.detail, state: step.state });
    }
  }
  return groups;
}

export const connectionKey = (item: Connectable) => item.kind === "app" ? `app ${item.app.slug}` : `server ${item.server.name}`;

export const teamStates: Record<TeamPart["state"], string> = { working: "Working", waiting: "Needs your answer", done: "Done", failed: "Not finished" };
/** Whether one run gave parts of its task to other bots. */
export const askedTeam = (events: readonly StreamEvent[], runId: string): boolean =>
  events.some(({ runId: owner, data }) => owner === runId && data.type === "harness.event" && data.event.type === "tool.call" && data.event.tool === ASK_TEAM);

/** What the Dual offered to connect in one run, each once. A call that was refused or failed offers nothing. */
export function offeredConnections(events: readonly StreamEvent[], runId: string): Connectable[] {
  const calls = new Map<string, unknown>();
  const offered = new Map<string, Connectable>();
  for (const { runId: owner, data } of events) {
    if (owner !== runId || data.type !== "harness.event") continue;
    const item = data.event;
    if (item.type === "tool.call" && item.tool === CONNECT_APP) calls.set(item.callId, item.input);
    if (item.type === "tool.result" && !item.isError && calls.has(item.callId)) {
      for (const choice of connectChoices(calls.get(item.callId)).found) offered.set(connectionKey(choice), choice);
    }
  }
  return [...offered.values()];
}
