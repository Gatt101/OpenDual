import { expect, it } from "vitest";
import type { Approval, CounterpartProfile, Inbox, StreamEvent } from "@opendual/protocol";
import { traitLines } from "@opendual/protocol";
import { accessSummary, appRows, appSlug, withApp } from "../src/renderer/abilities.tsx";
import { approvalPreview, approvalTitle, endedWell, groupSteps, statusOf, usageText, workSteps } from "@opendual/conversation";
import { modelOf } from "../src/renderer/profile-panel.tsx";
import { unread } from "../src/renderer/rail.tsx";
import { matching } from "../src/renderer/settings.tsx";

const harness = (seq: number, event: Record<string, unknown>): StreamEvent => ({
  seq, runId: "r1", conversationId: "c1", at: seq,
  data: { type: "harness.event", event: { runId: "r1", at: seq, ...event } },
} as StreamEvent);

it("lists a run's tool calls as steps, with outcomes and the one waiting on the owner", () => {
  const events = [
    harness(1, { type: "tool.call", callId: "a", tool: "list_files", step: 1, input: {} }),
    harness(2, { type: "tool.result", callId: "a", tool: "list_files", isError: false, ms: 3, truncated: false }),
    harness(3, { type: "tool.call", callId: "b", tool: "read_file", step: 2, input: { path: "src/app.ts" } }),
    harness(4, { type: "tool.result", callId: "b", tool: "read_file", isError: true, ms: 3, truncated: false }),
    harness(5, { type: "tool.call", callId: "c", tool: "write_file", step: 3, input: { path: "REVIEW.md", content: "x" } }),
    { ...harness(6, { type: "tool.call", callId: "z", tool: "read_file", step: 1, input: { path: "other" } }), runId: "r2" } as StreamEvent,
  ];
  expect(workSteps(events, "r1", true).map(({ label, state }) => [label, state])).toEqual([
    ["Listed project files", "done"], ["Read src/app.ts", "failed"], ["Wrote REVIEW.md", "asking"],
  ]);
  const declined = [...events, harness(7, { type: "policy.decision", callId: "c", tool: "write_file", actionClass: "write", decision: "ask", result: "rejected" })];
  expect(workSteps(declined, "r1").at(-1)).toMatchObject({ state: "declined", detail: "Rejected" });
});

const approval = (tool: string, input: unknown): Approval => ({
  id: "a1", runId: "r1", conversationId: "c1", tool, actionClass: "write", input, status: "pending",
  createdAt: 0, expiresAt: 1, resolvedAt: null, counterpart: { id: "6f1c1c7e-8f0a-4f43-9d55-2f6e3f0f2a10", name: "Atlas" },
} as Approval);

it("names who asks and previews a file write as added lines, with hidden direction marks escaped", () => {
  const write = approval("write_file", { path: "REVIEW.md", content: "# Review\nok \u202e" });
  expect(approvalTitle(write)).toBe("Atlas wants to write REVIEW.md");
  expect(approvalPreview(write)).toEqual({ kind: "diff", lines: ["+++ REVIEW.md", "+ # Review", "+ ok \\u202e"], more: 0 });
  const long = approvalPreview(approval("write_file", { path: "a", content: Array(50).fill("l").join("\n") }));
  expect(long.lines).toHaveLength(41);
  expect(long.more).toBe(10);
  const edit = approval("write_file", { path: "a.ts", edits: [{ find: "old\u202e", replace: "new\nline" }] });
  expect(approvalPreview(edit)).toEqual({ kind: "diff", lines: ["+++ a.ts", "- old\\u202e", "+ new", "+ line"], more: 0 });
  expect(approvalPreview(approval("save", { text: "x" })).kind).toBe("json");
});

it("puts waiting before working before ready in a counterpart's status", () => {
  const id = "c";
  expect(statusOf(id, [])).toEqual({ text: "Ready", tone: "idle" });
  const working = { counterpartId: id, conversationId: "1", title: "Review", state: "working" } as const;
  expect(statusOf(id, [working]).text).toBe("Working on Review");
  expect(statusOf(id, [working, { ...working, conversationId: "2", state: "waiting" }]).tone).toBe("waiting");
  const ended = (outcome: "done" | "failed", finishedAt: number) => ({ counterpartId: id, finishedAt, outcome }) as Inbox["recent"][number];
  expect(endedWell(id, [ended("failed", 1), ended("done", 2)])).toBe(true);
  expect(endedWell(id, [ended("failed", 3), ended("done", 2)])).toBe(false);
  expect(endedWell(id, [])).toBe(false);
});

it("turns the personality dials into instructions", () => {
  expect(traitLines(undefined)).toEqual([]);
  expect(traitLines({ tone: 90, detail: 10, initiative: 50 })).toEqual([
    "Be direct. Lead with the problem.", "Keep answers short.", "Suggest next steps and wait for a yes.",
  ]);
});

it("marks a counterpart unread only for work finished after the owner last looked", () => {
  const recent = [{ counterpartId: "a", conversationId: "1", runId: "r", title: "Review", outcome: "done", finishedAt: 200 }] as const;
  expect(unread("a", [...recent], 100)).toBe(true);
  expect(unread("a", [...recent], 200)).toBe(false);
  expect(unread("b", [...recent], 0)).toBe(false);
});

it("sums up a counterpart's access for the composer in plain words", () => {
  const scoped = { id: "6f1c1c7e-8f0a-4f43-9d55-2f6e3f0f2a10", workspace: { root: "/work", access: "write" } } as CounterpartProfile;
  expect(accessSummary(undefined, null)).toBe("Uses available tools automatically");
  expect(accessSummary(scoped, "/work")).toBe("Reads and saves in your project · acts automatically");
  expect(accessSummary(scoped, "/moved")).toBe("No file access");
  const gmail = { account: "ca_1", app: "gmail", access: "read" } as const;
  expect(accessSummary({ ...scoped, apps: [gmail], web: true }, "/work")).toBe("Reads and saves in your project · uses Gmail and the web · acts automatically");
  expect(accessSummary({ ...scoped, workspace: null, apps: [gmail] }, "/work")).toBe("Uses Gmail · acts automatically");
  expect(accessSummary({ ...scoped, workspace: null, apps: [{ ...gmail, access: "write" }] }, "/work")).toBe("Uses Gmail · acts automatically");
});

it("shows each account as granted, connected, gone or still to connect", () => {
  const connections = [
    { id: "ca_1", app: "slack", status: "ACTIVE", alias: null }, { id: "ca_2", app: "gmail", status: "ACTIVE", alias: "Work" },
    { id: "ca_3", app: "gmail", status: "EXPIRED", alias: "Home" },
  ];
  const grants = [{ account: "ca_2", app: "gmail", access: "write" as const }, { account: "ca_3", app: "gmail", label: "Home", access: "read" as const }];
  const rows = appRows(connections, grants, ["Gmail", "Google Drive"].map(appSlug));
  expect(rows.map(({ name, label, connected, access, account }) => [name, label, connected, access, account])).toEqual([
    ["Gmail", "Work", true, "write", "ca_2"], ["Slack", undefined, true, "none", "ca_1"],
    ["Gmail", "Home", false, "read", "ca_3"], ["Google Drive", undefined, false, "none", undefined],
  ]);
  expect(withApp(grants, rows[0]!, "read")).toEqual([grants[1], { account: "ca_2", app: "gmail", label: "Work", access: "read" }]);
  expect(withApp(grants, rows[0]!, "none")).toEqual([grants[1]]);
  expect(withApp([], { ...rows[0]!, label: `\u202e${"x".repeat(100)}` }, "read")[0]?.label).toBe("x".repeat(80));
});

it("says which app and account an action uses, and which site a page is on", () => {
  expect(approvalTitle(approval("act_in_app", { account: "gmail (Work)", action: "GMAIL_SEND_EMAIL" }))).toBe("Atlas wants to send email in Gmail (Work)");
  expect(approvalTitle(approval("web_fetch", { url: "https://example.com/a?b=c" }))).toBe("Atlas wants to open a page on example.com");
  const steps = workSteps([harness(1, { type: "tool.call", callId: "a", tool: "read_from_app", step: 1, input: { account: "gmail (Work)", action: "GMAIL_FETCH_EMAILS" } })], "r1");
  expect(steps[0]?.label).toBe("Used an app: fetch emails in Gmail (Work)");
});

it("sums up usage and names the chat's own model first", () => {
  expect(usageText({ days: 30, messages: 1, inputTokens: 34_200, outputTokens: 900 })).toBe("1 message · 34.2K tokens read · 900 written");
  expect(usageText({ days: 30, messages: 0, inputTokens: 0, outputTokens: 0 })).toBe("Not used yet.");
  const chat = { id: "c", title: "Chat", createdAt: 1, model: { kind: "configured", modelId: "chat-model" } } as const;
  expect(modelOf(undefined, undefined, chat)).toBe("chat-model");
});

it("finds settings by name or keyword, within their group", () => {
  expect(matching("").map(({ label }) => label)).toEqual(["This computer", "You", "This app"]);
  expect(matching("", false, true).map(({ label }) => label)).toEqual(["This computer", "You", "This browser"]);
  expect(matching("theme").flatMap(({ sections }) => sections.map(({ id }) => id))).toEqual(["appearance"]);
  expect(matching("you rules").flatMap(({ sections }) => sections.map(({ id }) => id))).toEqual(["you"]);
  expect(matching("nothing like this")).toEqual([]);
  expect(matching("evals")).toEqual([]);
  expect(matching("server vps").flatMap(({ sections }) => sections.map(({ id }) => id))).toEqual(["remote"]);
  expect(matching("sign out")).toEqual([]);
  expect(matching("sign out", false, true).flatMap(({ sections }) => sections.map(({ id }) => id))).toEqual(["sign-out"]);
  expect(matching("server vps", false, true)).toEqual([]);
  expect(matching("this browser", false, true).flatMap(({ sections }) => sections.map(({ id }) => id))).toEqual(["view", "appearance", "sign-out"]);
  expect(matching("evals", true).flatMap(({ sections }) => sections.map(({ id }) => id))).toEqual(["evals"]);
});

it("groups repeated work steps and hides internal account aliases from the label", () => {
  const grouped = groupSteps([
    { id: "1", label: "Searched Gmail in gmail_alex-demo", state: "done" },
    { id: "2", label: "Searched Gmail in gmail_alex-demo", state: "done" },
    { id: "3", label: "Searched Gmail in gmail_alex-demo", state: "done" },
    { id: "4", label: "Read src/app.ts", state: "done" },
  ]);
  expect(grouped.map(({ label, count }) => [label, count])).toEqual([
    ["Searched Gmail", 3],
    ["Read src/app.ts", 1],
  ]);
});
