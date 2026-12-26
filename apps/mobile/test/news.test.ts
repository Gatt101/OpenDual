import { say } from "@opendual/core/providers/scripted";
import { expect, it } from "vitest";
import type { Computer } from "../src/computers";
import { lookForNews } from "../src/news";
import { computer } from "./screens.tsx";

const paired = (deviceId: string): Computer => ({ name: "Phone", label: "Home", pairing: { deviceId, urls: ["http://127.0.0.1:1"], key: new Uint8Array(32) } });
function notes() {
  let kept: string | null = null;
  return { read: async () => kept, write: async (text: string) => { kept = text; }, get kept() { return kept; } };
}

it("tells of finished work once, with the bot's name and the chat to open, and keeps no titles", async () => {
  const { client } = await computer([say("First."), say("Second.")]);
  const memory = notes();
  const look = () => lookForNews([paired("home")], () => client, memory);
  const [bot] = (await client.counterparts())!.counterparts;
  const run = async (title: string) => {
    const chat = await client.call({ op: "createConversation", title });
    await client.call({ op: "send", conversationId: chat.id, text: title, attachments: [] });
    await expect.poll(async () => (await client.call({ op: "inbox" })).recent.some(({ conversationId }) => conversationId === chat.id)).toBe(true);
    return chat;
  };
  await run("Old work");
  expect(await look()).toEqual([]); // the first look is only where to start from
  const chat = await run("Secret plan");
  const [news, ...more] = await look();
  expect(more).toEqual([]);
  expect(news).toMatchObject({ title: bot!.name, place: { deviceId: "home", counterpartId: bot!.id, conversationId: chat.id } });
  expect(news!.body).toMatch(/^Done · /);
  expect(await look()).toEqual([]);
  expect(memory.kept).not.toContain("Secret");
});

it("keeps what it knew of a computer that does not answer, and tells of the others", async () => {
  const { client } = await computer([say("Done.")]);
  const memory = notes();
  let reachable = true;
  const both = () => lookForNews([paired("home"), paired("away")], ({ pairing }) => pairing.deviceId === "home" || reachable ? client : { ...client, call: async () => { throw new Error("offline"); } }, memory);
  await both();
  reachable = false;
  const chat = await client.call({ op: "createConversation", title: "Work" });
  await client.call({ op: "send", conversationId: chat.id, text: "Go", attachments: [] });
  await expect.poll(async () => (await client.call({ op: "inbox" })).recent.length).toBe(1);
  expect((await both()).map(({ place }) => place.deviceId)).toEqual(["home"]);
  reachable = true;
  expect((await both()).map(({ place }) => place.deviceId)).toEqual(["away"]);
});
