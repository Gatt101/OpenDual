import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DEFAULT_COUNTERPART_ID, FOUND_CHATS, type FoundChat } from "@opendual/protocol";
import { FoundChats } from "../src/renderer/chat-search.tsx";

const chat = (id: string, snippet: string[] = []): FoundChat => ({ counterpartId: DEFAULT_COUNTERPART_ID, conversationId: id, title: "Trip <b>", at: 1, snippet });
const show = (chats: FoundChat[], more: { waiting?: boolean; problem?: string } = {}) => renderToStaticMarkup(
  <FoundChats answer={{ query: "hotel", chats, problem: more.problem }} waiting={more.waiting ?? false} profiles={[]} open={() => {}} />);

it("shows what matched as text, never as HTML", () => {
  const html = show([chat("one", ["<img src=x> the ", "hotel", " in Lisbon"])]);
  expect(html).toContain("&lt;img src=x&gt; the <mark>hotel</mark> in Lisbon");
  expect(html).toContain("Trip &lt;b&gt;");
  expect(html).toContain("1 chat<");
});

it("says when it is searching, found nothing, found too much, or could not search", () => {
  expect(show([])).toContain("No chat matches.");
  expect(show([chat("one")], { waiting: true })).toMatch(/Searching….*Trip/);
  expect(show(Array.from({ length: FOUND_CHATS }, (_, index) => chat(String(index))))).toContain(`First ${FOUND_CHATS} chats`);
  const failed = show([], { problem: "Update OpenDual on the server to search your chats." });
  expect(failed).toContain("Update OpenDual on the server");
  expect(failed).not.toContain("No chat matches.");
});
