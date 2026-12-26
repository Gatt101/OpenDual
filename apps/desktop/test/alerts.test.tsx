import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { draftNote, senderOf } from "@opendual/conversation";
import { DEFAULT_COUNTERPART_ID, type Alert } from "@opendual/protocol";
import { HostError } from "@opendual/host-client";
import { keepsRunning } from "../src/main/background.ts";
import { AlertCards } from "../src/renderer/alerts.tsx";
import { InboxPanel } from "../src/renderer/inbox.tsx";

const alert = (id: string, more: Partial<Alert> = {}): Alert => ({
  id, counterpartId: DEFAULT_COUNTERPART_ID, conversationId: `chat-${id}`, runId: `run-${id}`, text: `Priya needs form ${id}`, from: "Priya <priya@example.com>", at: 1, seen: false, ...more,
});

it("shows at most three cards, each with who wrote and what came of the draft, as plain text", () => {
  const cards = (alerts: Alert[]) => renderToStaticMarkup(<AlertCards alerts={alerts} profiles={[]} open={() => {}} mute={() => {}} dismiss={() => {}} />);
  const html = cards([alert("1", { draft: true, drafted: true, text: "<b>Hi</b>" }), alert("2"), alert("3"), alert("4")]);
  expect(html).toContain("&lt;b&gt;Hi&lt;/b&gt;");
  expect(html).toContain("From Priya (priya@example.com)");
  expect(html.match(/Reply drafted/g)).toHaveLength(1);
  expect(html).toContain("form 3");
  expect(html).not.toContain("form 4");
  expect(html).toContain('aria-live="polite"');
  expect(draftNote({ draft: true })).toBe("Drafting a reply…");
  expect(senderOf("ana@example.com")).toBe("ana@example.com");
});

it("lists an alert once in the Inbox, not again as finished work", () => {
  const html = renderToStaticMarkup(<InboxPanel profiles={[]} open={() => {}} close={() => {}} inbox={{
    active: [], alerts: [alert("1")],
    recent: [{ counterpartId: DEFAULT_COUNTERPART_ID, conversationId: "chat-1", runId: "run-1", title: "Told already", outcome: "done", finishedAt: 1 }],
  }} />);
  expect(html).toContain("Priya needs form 1");
  expect(html).not.toContain("Told already");
});

it("keeps running after the window closes only when something is on, here or on the server shown", async () => {
  const host = (level: "off" | "tell", enabled?: boolean) => async () => ({ request: async (path: string) => path === "/v1/proactive"
    ? { bots: [{ counterpartId: DEFAULT_COUNTERPART_ID, level, matters: "", muted: [], ready: true }], offer: false }
    : path === "/v1/routines" && enabled !== undefined ? [{ routine: { kind: "cron", enabled } }] : [] }) as never;
  const old = async () => ({ request: async () => { throw new HostError(404, "Not found"); } }) as never;
  expect(await keepsRunning(host("off"))).toBe(false);
  expect(await keepsRunning(host("tell"))).toBe(true);
  expect(await keepsRunning(host("off", true))).toBe(true);
  expect(await keepsRunning(host("off", false))).toBe(false);
  expect(await keepsRunning(host("off"), host("tell"))).toBe(true);
  expect(await keepsRunning(host("tell"), host("off"))).toBe(true);
  expect(await keepsRunning(host("off"), old)).toBe(false);
  expect(await keepsRunning(async () => { throw new Error("still starting"); })).toBe(true);
  expect(await keepsRunning(() => new Promise(() => {}), undefined, 10)).toBe(true);
});
