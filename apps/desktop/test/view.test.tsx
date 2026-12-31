import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_COUNTERPART_ID, type Activity, type Approval, type CounterpartProfile } from "@opendual/protocol";
import type { DesktopApi } from "../src/shared/bridge.ts";
import { ApprovalCard } from "../src/renderer/approval.tsx";
import { Rail } from "../src/renderer/rail.tsx";
import { matching } from "../src/renderer/settings.tsx";
import { stepsFor } from "../src/renderer/setup.tsx";
import { readView, saveView, type View } from "../src/renderer/view.tsx";

afterEach(() => vi.unstubAllGlobals());
const nothing = () => {};
const bot = (id: string, name: string): CounterpartProfile => ({
  id, templateId: "custom", templateVersion: 1, revision: 1, name, role: name, style: "", responsibilities: ["Work"], model: { kind: "inherit" }, mode: "copilot", status: "active",
});
const scout = "6f1c1c7e-8f0a-4f43-9d55-2f6e3f0f2a10";
const rail = (view: View | undefined, more: { who?: string; activity?: Activity[]; unseen?: number; connection?: "live" | "reconnecting"; active?: string } = {}) => renderToStaticMarkup(<Rail view={view} api={{} as DesktopApi}
  profiles={[bot(DEFAULT_COUNTERPART_ID, "Dual"), bot(scout, "Scout"), bot("6f1c1c7e-8f0a-4f43-9d55-2f6e3f0f2a11", "Writer")]} who={more.who ?? DEFAULT_COUNTERPART_ID} activity={more.activity ?? []} recent={[]} seen={() => 0} conversations={[]} selected={null}
  connection={more.connection ?? "live"} unseen={more.unseen ?? 0} inboxOpen={false} inbox={nothing} routines={nothing} switchTo={nothing} openChat={nothing} newChat={nothing} renameChat={nothing} exportChat={nothing} deleteChat={nothing} create={nothing}
  dual={null} openDual={nothing} edit={nothing} archive={nothing} settings={nothing} usage={nothing} switchComputer={nothing} addComputer={nothing}
  computers={{ active: more.active ?? null, servers: [{ id: "server", name: "Office", target: "office.example" }] }} />);
const listed = (html: string) => ["New chat<", "Inbox", "Automations", "Usage", "Search chats", "Scout", "Add a bot", "This computer"].filter((text) => html.includes(text));

it("lists more in the sidebar with each view, and everything when nobody chose one", () => {
  expect(listed(rail("easy"))).toEqual(["New chat<"]);
  expect(listed(rail("standard"))).toEqual(["Inbox", "Automations", "Search chats"]);
  expect(listed(rail("advanced"))).toEqual(["Inbox", "Automations", "Usage", "Search chats", "Scout", "Add a bot", "This computer"]);
  expect(rail(undefined)).toBe(rail("advanced"));
});

it("never hides what needs the owner, or the way back from a server", () => {
  const waiting = rail("easy", { activity: [{ counterpartId: scout, state: "waiting", title: "Trains" } as Activity] });
  expect(listed(waiting)).toEqual(["New chat<", "Inbox", "Scout"]);
  expect(waiting).toContain("1 waiting");
  expect(waiting).not.toContain("Writer");
  expect(rail("easy", { unseen: 2 })).toContain("2 new");
  expect(rail("easy", { who: scout })).toContain("Scout");
  expect(rail("easy", { connection: "reconnecting" })).toContain("Reconnecting to OpenDual");
  expect(rail("easy", { active: "server" })).toContain("This computer");
});

it("shows who gets it in every view, and leaves lasting permission out of Easy", () => {
  const approval: Approval = {
    id: "approval", runId: "run", conversationId: "chat", tool: "act_in_app", actionClass: "external", status: "pending", createdAt: 0, expiresAt: Date.now() + 60_000, resolvedAt: null, forChat: true,
    input: { account: "gmail", action: "GMAIL_SEND_EMAIL", arguments: { subject: "Hi", recipient_email: "sam@example.com" } },
  };
  const card = (simple: boolean) => renderToStaticMarkup(<ApprovalCard approval={approval} simple={simple} decide={async () => {}} />);
  for (const simple of [true, false]) for (const text of ["To: sam@example.com", "Details", "Deny", "Allow once"]) expect(card(simple)).toContain(text);
  expect(card(true)).not.toContain("Allow all");
  expect(card(false)).toContain("Allow all for this session");
});

it("lists fewer settings in a simpler view, but a search and a link still reach them all", () => {
  const ids = (...options: Parameters<typeof matching>) => matching(...options).flatMap(({ sections }) => sections.map(({ id }) => id));
  expect(ids("", true, false, "easy")).toEqual(["model", "apps", "phone", "update", "you", "view", "appearance"]);
  expect(ids("", true, false, "standard")).toHaveLength(10);
  expect(ids("", true, false, "advanced")).toHaveLength(15);
  expect(ids("mcp", true, false, "easy")).toEqual(["mcp"]);
  expect(ids("", true, false, "easy", "status")).toContain("status");
  expect(ids("", false, true, "easy")).toContain("sign-out");
});

it("asks less in setup for a simpler view, and always the first job last", () => {
  expect(stepsFor(false, true, "easy")).toEqual(["profile", "view", "work", "model", "first"]);
  expect(stepsFor(false, true, "standard")).toEqual(["profile", "view", "work", "way", "model", "connect", "first"]);
  expect(stepsFor(false, true, "advanced")).toHaveLength(9);
  // A server that is already set up asks only who its Dual is; one from before Duals is never asked that.
  expect(stepsFor(true, true, "easy")).toEqual(["work", "first"]);
  expect(stepsFor(false, false, "easy")).toEqual(["profile", "view", "model", "first"]);
});

it("remembers the view on this device, and works without storage", () => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) });
  expect(readView()).toBeUndefined();
  saveView("easy");
  expect(readView()).toBe("easy");
  kept.set("opendual.view", "other");
  expect(readView()).toBeUndefined();
  vi.stubGlobal("localStorage", undefined);
  expect(() => saveView("easy")).not.toThrow();
  expect(readView()).toBeUndefined();
});
