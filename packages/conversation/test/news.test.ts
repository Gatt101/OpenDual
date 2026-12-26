import { expect, it } from "vitest";
import type { Inbox } from "@opendual/protocol";
import { newsSince } from "../src/index.ts";

const chat = (id: string, state: "waiting" | "working") => ({ counterpartId: "bot", conversationId: id, title: `Chat ${id}`, state });
const run = (id: string, finishedAt: number, more: Partial<Inbox["recent"][number]> = {}) =>
  ({ counterpartId: "bot", conversationId: `of-${id}`, runId: id, title: `Work ${id}`, outcome: "done" as const, finishedAt, ...more });
const texts = (before: Inbox, now: Inbox) => newsSince(before, now).map(({ text }) => text);

it("tells of a chat that starts waiting once, and again when it waits anew", () => {
  const working = { active: [chat("a", "working")], recent: [] };
  const waiting = { active: [chat("a", "waiting")], recent: [] };
  expect(newsSince(working, waiting)).toEqual([{ counterpartId: "bot", conversationId: "a", text: "Needs approval · Chat a" }]);
  expect(texts(waiting, waiting)).toEqual([]);
  expect(texts(waiting, working)).toEqual([]);
});

it("tells how new work ended, but not what the owner stopped, live answers, or old work that is back in the list", () => {
  const before = { active: [], recent: [run("b", 20), run("a", 10)] };
  const now = { active: [], recent: [run("f", 50, { live: true }), run("e", 40, { outcome: "stopped" }), run("d", 30, { outcome: "provider_unavailable" }), run("c", 20), run("b", 20), run("old", 5)] };
  expect(texts(before, now)).toEqual(["The model is not answering · Work d", "Done · Work c"]);
  expect(texts({ active: [], recent: [] }, before)).toEqual(["Done · Work b", "Done · Work a"]);
});

it("gives each chat one item: a question first, then the newest work", () => {
  const same = { conversationId: "a", title: "Chat a" };
  const recent = [run("2", 20, { ...same, outcome: "budget" }), run("1", 10, same)];
  expect(texts({ active: [], recent: [] }, { active: [], recent })).toEqual(["Paused · Chat a"]);
  expect(texts({ active: [], recent: [] }, { active: [chat("a", "waiting")], recent })).toEqual(["Needs approval · Chat a"]);
});

it("tells of an alert once in its own words, until it was seen anywhere, and not again when its draft is done", () => {
  const alert = { id: "x", counterpartId: "bot", conversationId: "a", runId: "1", text: "Priya needs the form by 5 PM", from: "Priya", at: 5, seen: false };
  const before = { active: [], recent: [], alerts: [] };
  const now = { active: [], recent: [], alerts: [alert] };
  expect(newsSince(before, now)).toEqual([{ counterpartId: "bot", conversationId: "a", text: "Priya needs the form by 5 PM", alert }]);
  expect(newsSince(now, { ...now, recent: [run("1", 20, { conversationId: "a" })] })).toEqual([]);
  expect(texts(before, { ...now, alerts: [{ ...alert, seen: true }] })).toEqual([]);
  expect(texts(before, { ...now, alerts: [{ ...alert, quiet: true }] })).toEqual([]);
  expect(texts({ ...now, alerts: [{ ...alert, id: "y", at: 9 }] }, now)).toEqual([]); // back in the list
  expect(texts({ active: [], recent: [] }, now)).toEqual([]);
  // A question about sending the draft is news of its own.
  expect(texts(now, { ...now, active: [chat("a", "waiting")] })).toEqual(["Needs approval · Chat a"]);
});
