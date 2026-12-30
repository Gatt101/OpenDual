import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { counterpartProfileSchema, DEFAULT_COUNTERPART_ID, settingsSchema, workspaceStatusSchema } from "@opendual/protocol";
import { call, say } from "@opendual/core/providers/scripted";
import { afterEach, expect, it, vi } from "vitest";
import { computer, mount, opened } from "./screens.tsx";
import { ChatModel } from "../src/ChatModel";
import { ChatScreen } from "../src/ChatScreen";
import { UsageScreen } from "../src/UsageScreen";
import { NotesScreen } from "../src/NotesScreen";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("sends a message, then shows the answer and its steps in plain words", async () => {
  const { client } = await computer([call({ name: "remember", input: { fact: "Prefers trains" } }), say("I will remember that.")]);
  const id = crypto.randomUUID();
  await client.call({ op: "createBot", counterpartId: id, templateId: "custom", name: "Trips", responsibilities: ["Plan trips"] });
  const conversation = await client.call({ op: "createConversation", title: "Travel", counterpartId: id });
  const counterpart = (await client.counterparts())!.counterparts.find((item) => item.id === id)!;
  const phone = await mount(<ChatScreen client={client} conversation={conversation} counterpart={counterpart} onBack={vi.fn()} onUnpaired={async () => undefined} />);
  await phone.sees("Live");
  await phone.type("Message Trips", "I prefer trains");
  await phone.press("Send message");
  await phone.sees(/I prefer trains[\s\S]*I will remember that\./);
  await phone.press("Activity");
  await phone.sees(/Latest request · Done[\s\S]*Saved a fact to memory/);
});

it("shows that a bot is thinking, then its steps, in the chat itself", async () => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  const { client } = await computer([async () => { await held; return call({ name: "remember", input: { fact: "Prefers trains" } }); }, say("Saved.")]);
  const conversation = await client.call({ op: "createConversation", title: "Travel" });
  const counterpart = (await client.counterparts())!.counterparts[0]!;
  const phone = await mount(<ChatScreen client={client} conversation={conversation} counterpart={counterpart} onBack={vi.fn()} onUnpaired={async () => undefined} />);
  await phone.sees("Live");
  await phone.type(`Message ${counterpart.name}`, "I prefer trains");
  await phone.press("Send message");
  await phone.sees(/T\s*h\s*i\s*n\s*k\s*i\s*n\s*g/);
  answer();
  await phone.press("Worked through 1 step");
  await phone.sees("Saved a fact to memory");
});

it("allows everything in a bot's part from one question, and is not asked there again", async () => {
  const save = (path: string) => call({ name: "write_file", input: { path, content: "9:10" } });
  const { host, client } = await computer([call({ name: "ask_team", input: { parts: [{ bot: "Scout", task: "Write up the trains" }] } }), save("one.md"), save("two.md"), say("Saved both."), say("All done.")], {});
  const scout = crypto.randomUUID();
  await client.call({ op: "createBot", counterpartId: scout, templateId: "custom", name: "Scout", responsibilities: ["Travel"] });
  const { path } = await host.request("/v1/workspace", workspaceStatusSchema);
  await host.request(`/v1/counterparts/${scout}`, counterpartProfileSchema, { revision: 1, workspace: { root: path, access: "write" } }, "PUT");
  const people = (await client.counterparts())!.counterparts;
  const chat = await client.call({ op: "createConversation", title: "Travel" });
  const open = vi.fn();
  const phone = await mount(<ChatScreen client={client} conversation={chat} counterpart={people.find(({ id }) => id !== scout)!} onBack={vi.fn()} onUnpaired={async () => undefined} onPart={open} />);
  await phone.sees("Live");
  await client.call({ op: "send", conversationId: chat.id, text: "Write up the trains", attachments: [] });
  await phone.press("Scout: Write up the trains. Needs your answer");
  const part = open.mock.calls[0]![0];
  const theirs = await mount(<ChatScreen client={client} conversation={{ id: part.conversationId, title: part.title }} counterpart={people.find(({ id }) => id === scout)!} onBack={vi.fn()} onUnpaired={async () => undefined} />);
  await theirs.press("Allow all for this session");
  await theirs.sees("In this chat, everything then runs without asking");
  await theirs.press("Yes, allow all");
  await theirs.sees("Saved both.");
  await phone.sees("All done.");
});

it("saves notes for every bot, and asks before leaving unsaved ones", async () => {
  const { client } = await computer();
  const back = vi.fn();
  const phone = await mount(<NotesScreen client={client} computer="My computer" onBack={back} />);
  await phone.type("Your notes", "Short updates.");
  await phone.back();
  await phone.sees("Leave without saving?");
  expect(back).not.toHaveBeenCalled();
  await phone.press("Keep writing");
  await phone.press("Save notes");
  await expect.poll(() => back.mock.calls.length).toBe(1);
  expect(await client.call({ op: "ownerNotes" })).toEqual({ text: "Short updates.", shared: true });
});

it("shows the chat's model by name, and picks another one by service", async () => {
  const { host, client } = await computer();
  const models = createServer((_request, response) => response.setHeader("Content-Type", "application/json").end(JSON.stringify({ data: [{ id: "maker/small-1" }, { id: "maker/large-1" }] })));
  await new Promise<void>((resolve) => { models.listen(0, "127.0.0.1", resolve); });
  try {
    const settings = await host.request("/v1/settings", settingsSchema);
    await host.request("/v1/settings", settingsSchema, { ...settings, provider: "openai-compatible", baseUrl: `http://127.0.0.1:${(models.address() as AddressInfo).port}/v1`, model: "maker/small-1" }, "PUT");
    const conversation = await client.call({ op: "createConversation", title: "Travel" });
    const phone = await mount(<ChatModel client={client} conversationId={conversation.id} name="Trips" />);
    await phone.sees("small-1");
    await phone.press("AI model for this chat: maker/small-1, Custom server. Change");
    await phone.sees("Trips’s usual model");
    await phone.press("maker/large-1");
    await phone.sees(/^large-1\s*$/);
    await phone.press(/^AI model for this chat: maker\/large-1/);
    await phone.press(/^Trips’s usual model/);
    await phone.sees(/^small-1\s*$/);
    // Its button opens the service this chat uses, with what it used today.
    const bot = (await client.counterparts())!.counterparts[0]!;
    const screen = await mount(<ChatScreen client={client} conversation={conversation} counterpart={bot} onBack={vi.fn()} onUnpaired={async () => undefined} />);
    await screen.press("Usage in this chat");
    await screen.sees("Used today");
    await screen.sees("0 tokens");
  } finally {
    models.close();
    models.closeAllConnections();
  }
});

it("shows what is left of each service, without where it runs", async () => {
  const { host, client } = await computer();
  const settings = await host.request("/v1/settings", settingsSchema);
  await host.request("/v1/settings", settingsSchema, { ...settings, provider: "openai-compatible", baseUrl: "https://private.example/v1", model: "m" }, "PUT");
  const back = vi.fn();
  const phone = await mount(<UsageScreen client={client} onBack={back} />);
  await phone.sees(/Custom server[\s\S]*cannot read your credits[\s\S]*No tokens recorded in the last 30 days/);
  expect(phone.text()).not.toContain("private.example");
  await phone.back();
  expect(back).toHaveBeenCalled();
});

it("shows who does what in a shared task, and opens a part's own chat", async () => {
  const { client } = await computer([call({ name: "ask_team", input: { parts: [{ bot: "Scout", task: "Find trains to Pune" }] } }), say("The 9:10 train."), say("Take the 9:10.")], {});
  const [lead, scout] = [crypto.randomUUID(), crypto.randomUUID()];
  for (const [id, name] of [[lead, "Trips"], [scout, "Scout"]] as const) await client.call({ op: "createBot", counterpartId: id, templateId: "custom", name, responsibilities: ["Travel"] });
  const people = (await client.counterparts())!.counterparts;
  const chat = await client.call({ op: "createConversation", title: "Travel", counterpartId: lead });
  const open = vi.fn();
  const phone = await mount(<ChatScreen client={client} conversation={chat} counterpart={people.find(({ id }) => id === lead)!} onBack={vi.fn()} onUnpaired={async () => undefined} onPart={open} />);
  await phone.sees("Live");
  await phone.type("Message Trips", "Get me to Pune");
  await phone.press("Send message");
  await phone.sees("Take the 9:10.");
  await phone.press("Scout: Find trains to Pune. Done");
  const part = open.mock.calls[0]![0];
  expect(part).toMatchObject({ counterpartId: scout, title: "Find trains to Pune" });
  const theirs = await mount(<ChatScreen client={client} conversation={{ id: part.conversationId, title: part.title }} counterpart={people.find(({ id }) => id === scout)!} onBack={vi.fn()} onUnpaired={async () => undefined} />);
  await theirs.sees(/Trips asked for this: Find trains to Pune[\s\S]*The 9:10 train\./);
});

it("folds many finished parts into one line, which opens to all of them", async () => {
  const names = ["Scout", "Baker", "Miller", "Porter"];
  const { client } = await computer([call({ name: "ask_team", input: { parts: names.map((bot) => ({ bot, task: "Report your news" })) } }), ...names.map(() => say("Nothing new.")), say("All quiet.")], {});
  for (const name of names) await client.call({ op: "createBot", counterpartId: crypto.randomUUID(), templateId: "custom", name, responsibilities: ["News"] });
  const lead = (await client.counterparts())!.counterparts.find(({ name }) => !names.includes(name))!;
  const chat = await client.call({ op: "createConversation", title: "News" });
  const phone = await mount(<ChatScreen client={client} conversation={chat} counterpart={lead} onBack={vi.fn()} onUnpaired={async () => undefined} />);
  await phone.sees("Live");
  await client.call({ op: "send", conversationId: chat.id, text: "What is new?", attachments: [] });
  await phone.sees(/4 bots on this[\s\S]*All done[\s\S]*All quiet\./);
  expect(phone.text()).not.toContain("Report your news");
  await phone.press("4 bots on this. 4 done");
  await phone.sees(/Scout[\s\S]*Report your news[\s\S]*Porter/);
});

it("connects an app a bot offered, from the phone", async () => {
  vi.stubEnv("COMPOSIO_API_KEY", "composio-secret-key");
  let items: object[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== "backend.composio.dev") return real(input, init);
    if (url.pathname.endsWith("/link")) return Response.json({ redirect_url: "https://connect.composio.dev/link/one" });
    if (url.pathname.endsWith("/auth_configs")) return Response.json({ items: [{ id: "ac_1", status: "ENABLED", toolkit: { slug: "outlook" } }] });
    return url.pathname.endsWith("/connected_accounts") ? Response.json({ items }) : new Response("{}", { status: 404 });
  });
  const offer = [call({ name: "connect_app", input: { apps: ["Outlook"], servers: ["GitHub"] } }), say("Use the button below.")];
  const { client } = await computer([...offer, ...offer], {});
  const id = crypto.randomUUID();
  await client.call({ op: "createBot", counterpartId: id, templateId: "custom", name: "Trips", responsibilities: ["Plan trips"] });
  const people = (await client.counterparts())!.counterparts;
  const open = async (bot: (typeof people)[number]) => {
    const conversation = await client.call({ op: "createConversation", title: "Mail", counterpartId: bot.id });
    const phone = await mount(<ChatScreen client={client} conversation={conversation} counterpart={bot} onBack={vi.fn()} onUnpaired={async () => undefined} />);
    await phone.sees("Live");
    await phone.type(`Message ${bot.name}`, "Connect Outlook");
    await phone.press("Send message");
    return phone;
  };
  const dual = await open(people.find((bot) => bot.id === DEFAULT_COUNTERPART_ID)!);
  await dual.press("Connect: Outlook");
  await dual.sees("Finish signing in in your browser");
  expect(opened).toEqual(["https://connect.composio.dev/link/one"]);
  expect(dual.text()).toMatch(/GitHub[\s\S]*open this chat in OpenDual on your computer/); // a server's token is only ever typed there
  items = [{ id: "ca_out", status: "ACTIVE", toolkit: { slug: "outlook" } }];
  await dual.comeBack();
  await dual.sees("Connected");
  // Another bot may use it only once the owner says so at the computer.
  const trips = await open(people.find((bot) => bot.id === id)!);
  await trips.sees("To let Trips use it, open this chat in OpenDual on your computer.");
});

it("says where to set up apps when there is no key yet", async () => {
  vi.stubEnv("COMPOSIO_API_KEY", "");
  const { client } = await computer([call({ name: "connect_app", input: { apps: ["Outlook"] } }), say("Use the button below.")], {});
  const dual = (await client.counterparts())!.counterparts.find((bot) => bot.id === DEFAULT_COUNTERPART_ID)!;
  const conversation = await client.call({ op: "createConversation", title: "Mail" });
  const phone = await mount(<ChatScreen client={client} conversation={conversation} counterpart={dual} onBack={vi.fn()} onUnpaired={async () => undefined} />);
  await phone.sees("Live");
  await phone.type(`Message ${dual.name}`, "Connect Outlook");
  await phone.press("Send message");
  await phone.sees("On your computer, open Settings → Apps.");
});
