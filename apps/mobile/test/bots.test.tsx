import { conversationsSchema, counterpartProfileSchema, counterpartProfilesSchema, dualStateSchema, mascotFor } from "@opendual/protocol";
import { call, say } from "@opendual/core/providers/scripted";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { computer, mount } from "./screens.tsx";
import { AddBotScreen } from "../src/AddBotScreen";
import { BotScreen } from "../src/BotScreen";
import { ConversationsScreen, useConversationsData } from "../src/ConversationsScreen";

it("adds a bot, opens its page from Chats, edits, pauses, archives and restores it", async () => {
  const { host, client } = await computer();
  const area = { id: crypto.randomUUID(), name: "Research" };
  await host.request("/v1/dual/setup", dualStateSchema, {
    dual: { profession: "custom", title: "Consultant", areas: [area], voice: { tone: 50, detail: 50, initiative: 50 }, standards: "", never: "" }, bots: [],
  });
  const created = vi.fn();
  function Phone() {
    const data = useConversationsData(client);
    const [page, setPage] = useState<string>();
    if (page === "new") return <AddBotScreen client={client} data={data} onBack={() => setPage(undefined)} onDone={(done) => { created(done); void data.load(); data.setWho(done.bot!); setPage(undefined); }} />;
    if (page) return <BotScreen client={client} data={data} id={page} onOpen={vi.fn()} onBack={() => setPage(undefined)} />;
    return <ConversationsScreen client={client} data={data} computer="My computer" onOpen={vi.fn()} onBot={setPage} onAddBot={() => setPage("new")}
      onSwitch={vi.fn()} onSetup={vi.fn()} onUsage={vi.fn()} onUnpair={async () => undefined} />;
  }
  const bots = async () => (await host.request("/v1/counterparts", counterpartProfilesSchema)).slice(1);
  const phone = await mount(<Phone />);
  await phone.press("Add a bot");
  await phone.press("Something else. Describe the job yourself.");
  await phone.type("Name", "Receipts");
  await phone.press("Area: None");
  await phone.press("Research");
  await phone.type("What it handles, one per line", "Sort receipts\n\nFlag odd ones");
  await phone.press("Create and open chat");
  await expect.poll(() => created.mock.calls, { timeout: 5000 }).toHaveLength(1);
  const [bot] = await bots();
  expect(bot).toMatchObject({ id: created.mock.calls[0]![0].bot, name: "Receipts", areaId: area.id, responsibilities: ["Sort receipts", "Flag odd ones"] });
  expect(bot!.workspace ?? null).toBeNull();
  expect(bot!.avatar).toEqual(mascotFor({ id: bot!.id, templateId: "custom" }));
  expect(await host.request(`/v1/conversations?counterpartId=${bot!.id}`, conversationsSchema)).toMatchObject([{ title: "Receipts" }]);

  await phone.press(/^About Receipts/);
  await phone.sees(/Flag odd ones[\s\S]*Nothing yet beyond its chats and memory/);
  await phone.press("Edit Receipts");
  await phone.type("Name", "Expenses");
  await phone.press("Lime");
  await phone.press("Change its look");
  await phone.press("Pear");
  await phone.press("Glad");
  await phone.press("Plum");
  await phone.press("Save changes");
  await phone.toggle("Pause Expenses", true);
  await phone.sees("Paused. Nothing new starts.");
  expect((await bots())[0]).toMatchObject({ name: "Expenses", color: "lime", paused: true, areaId: area.id, avatar: { kind: "mascot", body: "pear", eyes: "glad", second: "plum" } });

  await phone.press("Archive Expenses");
  await phone.press("Archive");
  await phone.press("Add a bot");
  expect((await bots())[0]).toMatchObject({ status: "archived" });
  await phone.press(/^Restore Expenses/);
  await phone.press(/^About Expenses/);
  expect((await bots())[0]).toMatchObject({ status: "active" });
  await phone.back();
  await phone.press("Add a bot");
});

it("opens the bot an earlier try made, even under another name", async () => {
  const { host, client } = await computer();
  const created = vi.fn();
  let lost = false;
  const flaky = { ...client, call: ((input: Parameters<typeof client.call>[0]) => {
    if (input.op !== "conversations" || !("counterpartId" in input) || lost) return client.call(input);
    lost = true;
    return Promise.reject(new Error("The connection dropped."));
  }) as typeof client.call };
  const Page = () => <AddBotScreen client={flaky} data={useConversationsData(client)} onBack={vi.fn()} onDone={created} />;
  const phone = await mount(<Page />);
  await phone.press("Something else. Describe the job yourself.");
  await phone.type("What it handles, one per line", "Sort receipts");
  await phone.type("Name", "\u{1F469}\u200D\u{1F4BB} Coder");
  await phone.sees("Try it without.");
  await phone.type("Name", "Receipts");
  await phone.press("Create and open chat");
  await phone.sees("The connection dropped.");
  await phone.type("Name", "Expenses");
  await phone.press("Create and open chat");
  await expect.poll(() => created.mock.calls, { timeout: 5000 }).toHaveLength(1);
  expect((await host.request("/v1/counterparts", counterpartProfilesSchema)).slice(1)).toMatchObject([{ name: "Receipts" }]);
});

it("shows what a bot remembers and did, and forgets a fact only after asking", async () => {
  const { client } = await computer([call({ name: "remember", input: { fact: "Prefers trains" } }), say("Saved.")]);
  const bot = crypto.randomUUID();
  await client.call({ op: "createBot", counterpartId: bot, templateId: "custom", name: "Trips", responsibilities: ["Plan trips"] });
  const chat = await client.call({ op: "createConversation", title: "Travel", counterpartId: bot });
  await client.call({ op: "send", conversationId: chat.id, text: "Remember I prefer trains" });
  await expect.poll(async () => (await client.call({ op: "inbox" })).recent, { timeout: 10_000 }).toHaveLength(1);
  const open = vi.fn();
  const Page = () => <BotScreen client={client} data={useConversationsData(client)} id={bot} onOpen={open} onBack={vi.fn()} />;
  const phone = await mount(<Page />);
  await phone.press("What it did");
  await phone.press(/^Saved a fact to memory.*Travel/);
  expect(open.mock.calls[0]![0].conversation).toEqual({ id: chat.id, title: "Travel" });
  await phone.back();
  await phone.press("Memory");
  await phone.press(/^Prefers trains/);
  await phone.press("Pin");
  await phone.press(/^Prefers trains.*Pinned/);
  await phone.press("Forget");
  await phone.sees("Forget this?");
  await phone.press("Forget");
  await phone.sees("No memories yet");
});

it("does not undo a change made on the computer while a bot is being edited on the phone", async () => {
  const { host, client } = await computer();
  const id = crypto.randomUUID();
  await client.call({ op: "createBot", counterpartId: id, templateId: "custom", name: "Trips", responsibilities: ["Plan trips"] });
  const path = `/v1/counterparts/${id}`;
  const Page = () => <BotScreen client={client} data={useConversationsData(client)} id={id} onOpen={vi.fn()} onBack={vi.fn()} />;
  const phone = await mount(<Page />);
  await phone.press("Edit Trips");
  await phone.type("Name", "Travel");
  await host.request(path, counterpartProfileSchema, { revision: 1, style: "Never book without asking." }, "PUT");
  await phone.comeBack();
  await phone.press("Save changes");
  await phone.sees("This bot has changed since you opened it.");
  expect(await host.request(path, counterpartProfileSchema)).toMatchObject({ name: "Trips", revision: 2 });
  await phone.press("Save changes");
  await phone.press("Edit Travel");
  expect(await host.request(path, counterpartProfileSchema)).toMatchObject({ name: "Travel", style: "Never book without asking.", revision: 3 });
});
