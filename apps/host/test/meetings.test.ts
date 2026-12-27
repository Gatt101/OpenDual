import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, say, scriptedProvider, type ScriptedTurn } from "@opendual/core/providers/scripted";
import type { TurnRequest } from "@opendual/core/types";
import type { Approval, Conversation, Run } from "@opendual/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { readToken } from "../src/config.ts";
import { startHost } from "../src/host.ts";
import { SqliteStore } from "../src/sqlite-store.ts";

// Reports go out every few seconds in real life.
vi.mock("node:timers/promises", async (load) => {
  const real = await load<typeof import("node:timers/promises")>();
  return { ...real, setTimeout: (ms: number, ...rest: [undefined, object?]) => real.setTimeout(ms === 10_000 || ms === 15_000 ? 50 : ms, ...rest) };
});

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.restoreAllMocks();
});

type Args = Record<string, unknown>;

/** A stand-in for OpenMeet, spoken to over real MCP: one bot, one agent, and a call the test drives. */
async function fakeOpenMeet({ current = true, port = 0 } = {}) {
  const state = {
    meeting: undefined as string | undefined,
    question: undefined as { question_id: string; question: string; answering_for?: { person: string; limits: string } } | undefined,
    messages: [] as string[],
    /** The list of tasks, with what people said about each that the agent has not heard yet. */
    tasks: [] as Array<{ task_id: string; key: string; title: string; request: string; worker?: string; private: boolean; status: string; log: string[]; messages: string[]; result?: Args }>,
    /** OpenMeet cannot be reached for the end of a task. */
    down: false,
    /** What people asked for about a task, told once. */
    taskNews: [] as object[],
    /** It lists a task, but its answer gets lost. */
    lost: false,
    captions: [{ at: 65, speaker: "Sam", text: "We ship on Friday." }],
    /** What the agent said or wrote, in order. */
    said: [] as Array<{ tool: string } & Args>,
    /** The agent left by itself, so it is told nothing more. */
    left: false,
  };
  const here = () => state.meeting ? { in_meeting: true, meeting_id: state.meeting } : { in_meeting: false };
  const task = ({ task_id: id }: Args) => state.tasks.find((item) => item.task_id === id)!;
  const news = (item: (typeof state.tasks)[number]) => ({ task_id: item.task_id, status: item.status, messages: item.messages.splice(0) });
  const tools: Record<string, { input?: string[]; run: (args: Args, gone: () => boolean) => Promise<object> | object }> = {
    join_meeting: { input: ["meeting_url"], run: () => { state.meeting = "m1"; return { ...here(), status: "joining" }; } },
    leave_meeting: { run: async () => {
      Object.assign(state, { meeting: undefined, left: true });
      await new Promise((resolve) => setTimeout(resolve, 200)); // The wait under way ends first, as it does in OpenMeet.
      return { left: true };
    } },
    get_transcript: { input: ["meeting_id", "limit"], run: () => {
      if (state.left) throw new Error("You were not in that meeting");
      return { captions: state.captions, status: "failed", reason: "timeout_exceeded_waiting_room" };
    } },
    get_decisions: { run: () => ({ decisions: [{ text: "Ship on Friday" }] }) },
    wait_for_question: { input: ["seconds"], run: async ({ seconds }, gone) => {
      for (let wait = 0; seconds && wait < 10 && !state.question && !state.messages.length; wait++) await new Promise((resolve) => setTimeout(resolve, 10));
      if (gone()) return {}; // As in OpenMeet, a caller that hung up takes nothing with it.
      return { question: null, ...here(), recent_captions: state.captions, ...state.question, messages: state.messages.splice(0), task_news: state.taskNews.splice(0) };
    } },
    request_to_speak: { input: ["text", "question_id", "request_id", ...(current ? ["private"] : [])], run: (args) => {
      if (args.question_id && args.question_id !== state.question?.question_id) throw new Error("Nobody is waiting for that answer any more.");
      if (args.question_id) state.question = undefined;
      state.said.push({ tool: "request_to_speak", ...args });
      return { status: "queued" };
    } },
    message_operator: { input: ["text"], run: (args) => { state.said.push({ tool: "message_operator", ...args }); return { sent: true }; } },
    report_task: { input: ["title", "request", "private", "request_id", "worker"], run: ({ title, request, worker, private: held, request_id: key }) => {
      // As in OpenMeet, this needs a meeting, and the same request ID gives the first task again.
      if (!state.meeting) throw new Error("You are not in a meeting. Call join_meeting first.");
      const known = state.tasks.find((item) => item.key === key);
      if (!known) state.tasks.push({ task_id: `t${state.tasks.length + 1}`, key, title, request, worker, private: held, status: "running", log: [], messages: [] } as unknown as (typeof state.tasks)[number]);
      return state.lost ? new Promise<object>(() => {}) : news(known ?? state.tasks.at(-1)!);
    } },
    update_task: { input: ["task_id", "progress"], run: (args) => {
      if (args.progress) task(args).log.push(String(args.progress));
      return news(task(args));
    } },
    finish_task: { input: ["task_id", "result", "failed", "private"], run: (args) => {
      if (state.down) throw new Error("Not now");
      if (task(args).status === "running") Object.assign(task(args), { status: args.failed ? "failed" : "done", result: args });
      return news(task(args));
    } },
  };
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body || "{}") as { id?: number; method?: string; params?: { name: string; arguments: Args } };
    const answer = (result: object) => { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ jsonrpc: "2.0", id, result })); };
    if (method === "initialize") return answer({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "OpenMeet", version: "1" } });
    if (method === "tools/list") {
      return answer({ tools: Object.entries(tools).map(([name, { input = [] }]) => ({
        name, description: name, inputSchema: { type: "object", properties: Object.fromEntries(input.map((key) => [key, {}])) },
      })) });
    }
    if (method !== "tools/call") return response.writeHead(202).end();
    try {
      answer({ content: [{ type: "text", text: JSON.stringify(await tools[params!.name]!.run(params!.arguments, () => response.destroyed)) }] });
    } catch (error) {
      answer({ content: [{ type: "text", text: (error as Error).message }], isError: true });
    }
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  cleanup.push(async () => { server.closeAllConnections(); server.close(); });
  return {
    state, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    set: (change: Partial<typeof state>) => { Object.assign(state, change); },
  };
}

type Brain = (request: { system: string; said: string; tools: string[]; last: boolean }) => ScriptedTurn;

async function folder(url: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "opendual-meetings-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "tools.json"), JSON.stringify({ servers: { openmeet: { url } } }));
  return dir;
}

async function dual(dataDir: string, brain: Brain) {
  const provider = scriptedProvider(Array.from({ length: 40 }, () => (request: TurnRequest) => {
    const texts = request.messages.filter(({ role, content }) => role === "user" && typeof content === "string").map(({ content }) => String(content));
    const turn = brain({
      system: String(request.system), said: texts.at(-1) ?? "", tools: request.tools.map(({ name }) => name),
      last: typeof request.messages.at(-1)!.content !== "string", // a tool has answered
    });
    return typeof turn === "function" ? turn(request) : turn;
  }));
  const host = await startHost({ dataDir, port: 0, provider });
  cleanup.push(() => host.close());
  const headers = { Authorization: `Bearer ${readToken(dataDir)}`, "Content-Type": "application/json" };
  const api = async <T>(path: string, body?: object): Promise<T> => {
    const response = await fetch(`${host.url}/v1/${path}`, { headers, ...(body && { method: "POST", body: JSON.stringify(body) }) });
    expect(response.ok, `${path}: ${response.status}`).toBe(true);
    return await response.json() as T;
  };
  return {
    host, provider, api, token: readToken(dataDir),
    send: (event: object) => api<Run>("presence/events", { presence: { kind: "desktop", name: "Test", can: ["text", "owner"] }, event }),
    chats: (bot?: string) => api<Conversation[]>(`conversations${bot ? `?counterpartId=${bot}` : ""}`),
    runs: (chat: string) => api<Run[]>(`conversations/${chat}/runs`),
    replies: async (chat: string) => (await api<Array<{ role: string; text: string }>>(`conversations/${chat}/messages`)).filter(({ role }) => role === "assistant").map(({ text }) => text),
  };
}

async function until<T>(check: () => T | undefined | Promise<T | undefined>): Promise<NonNullable<T>> {
  for (const end = Date.now() + 5_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 10))) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Timed out waiting for ${check}`);
}

const live = "You are in a live meeting";
const background = "This task came out of a live meeting";
const notes = "A meeting you were in has ended";

it("joins from a chat, answers aloud in a chat of its own, and writes notes it remembers", async () => {
  const openmeet = await fakeOpenMeet();
  const dataDir = await folder(openmeet.url);
  const store = new SqliteStore(join(dataDir, "host.sqlite"));
  store.memory.remember("The owner is leaving in May");
  store.close();
  const app = await dual(dataDir, ({ system, said, tools, last }) => {
    if (system.includes(notes)) {
      expect(tools).toEqual([]);
      expect(said).toContain("[1:05] Sam: We ship on Friday.");
      return say("The team ships on Friday.\n\n## Action items\n- Sam: the board");
    }
    if (system.includes(live)) {
      expect(tools).toEqual(["hand_off"]);
      expect(system).not.toContain("The owner is leaving in May");
      return say(said.includes("<question>\nWhat ships?\n</question>") && said.includes("Keep it under 50k") ? "Friday." : "?");
    }
    if (last) return say("Done.");
    if (said === "Leave") return call({ name: "openmeet__leave_meeting", input: {} });
    if (!said.startsWith("Join")) return say("Fine.");
    expect(system).toContain("The owner is leaving in May");
    expect(tools).toContain("openmeet__join_meeting");
    expect(tools).not.toContain("openmeet__wait_for_question");
    return call({ name: "openmeet__join_meeting", input: { meeting_url: "https://meet.google.com/abc-defg-hij" } });
  });
  const chat = await app.api<Conversation>("conversations", { title: "Mine" });
  await app.send({ type: "owner.message", conversationId: chat.id, text: "Join https://meet.google.com/abc-defg-hij. Keep it under 50k" });
  const meeting = await until(async () => (await app.chats()).find(({ title }) => title.startsWith("Meeting, ")));
  await until(async () => (await app.replies(chat.id)).includes("Done."));
  const told = JSON.stringify(app.provider.requests.at(-1)!.messages);
  expect(told).toContain("appears in the chat");
  expect(told).toContain(meeting.title);

  openmeet.set({ question: { question_id: "q1", question: "What ships?" } });
  const [answer] = await until(() => openmeet.state.said.length ? openmeet.state.said : undefined);
  const [run] = await app.runs(meeting.id);
  expect(answer).toEqual({ tool: "request_to_speak", text: "Friday.", question_id: "q1", request_id: run!.id });
  expect(run).toMatchObject({ lane: "realtime", origin: { type: "speech", presence: "meeting" } });

  // What was said is read before it leaves, because OpenMeet tells an agent that is gone nothing more.
  await app.send({ type: "owner.message", conversationId: chat.id, text: "Leave" });
  await until(async () => (await app.replies(meeting.id)).find((text) => text.includes("Action items")));
  // The chat it left from goes on at the same time, and its request must not be taken for one below.
  await until(async () => (await app.replies(chat.id)).filter((text) => text === "Done.").length === 2 || undefined);
  await app.send({ type: "owner.message", conversationId: meeting.id, text: "Thanks" });
  await until(async () => (await app.replies(meeting.id)).includes("Fine."));
  const later = JSON.stringify(app.provider.requests.at(-1)!.messages);
  expect(later).toContain("The meeting has ended. Its meeting_id in OpenMeet is m1.");
  expect(later).toContain("(The transcript is left out here.)");
  expect(later).not.toContain("[1:05] Sam");
  const other = await app.api<Conversation>("conversations", { title: "Other" });
  await app.send({ type: "owner.message", conversationId: other.id, text: "Hello" });
  await until(async () => (await app.replies(other.id)).length || undefined);
  expect(app.provider.requests.at(-1)!.system).toContain(`${meeting.title}: The team ships on Friday.`);
});

it("asks the owner before work from a meeting changes anything, and has what it looked up released first", async () => {
  const openmeet = await fakeOpenMeet();
  const app = await dual(await folder(openmeet.url), ({ system, said, tools, last }) => {
    if (system.includes(live)) return last ? say("I'll come back to you.") : call({ name: "hand_off", input: { task: said.split("<question>\n")[1]!.split("\n")[0] } });
    if (system.includes(background)) {
      expect(tools).not.toContain("openmeet__request_to_speak");
      if (last) return say("**Done** looking.");
      if (said.includes("time")) return call({ name: "current_time", input: {} });
      if (said.includes("decide")) return call({ name: "openmeet__get_decisions", input: {} });
      return call(said.includes("Save") ? { name: "write_note", input: { text: "From Sam" } } : { name: "read_notes", input: {} });
    }
    return say("?");
  });
  openmeet.set({ meeting: "m1", question: { question_id: "q1", question: "Look in the notes" } });
  await until(() => openmeet.state.said.length === 2 || undefined);
  const spoken = () => openmeet.state.said.map(({ text, question_id: question, private: held }) => [text, question, held]);
  // The two arrive in either order, since the work starts while the live turn still speaks.
  expect(spoken()).toEqual(expect.arrayContaining([["I'll come back to you.", "q1", undefined], ["**Done** looking.", undefined, true]]));

  openmeet.set({ question: { question_id: "q2", question: "What time is it?" } });
  await until(() => openmeet.state.said.length === 4 || undefined);
  expect(spoken()).toContainEqual(["**Done** looking.", undefined, false]);

  // It needs no approval to look at earlier meetings, but people here may not have been in them.
  openmeet.set({ question: { question_id: "q3", question: "What did we decide before?" } });
  await until(() => openmeet.state.said.length === 6 || undefined);
  expect(spoken().filter(([text, , held]) => text === "**Done** looking." && held)).toHaveLength(2);

  openmeet.set({ question: { question_id: "q4", question: "Save this" } });
  const [chat] = await app.chats();
  const approval = await until(async () => (await app.api<Approval[]>(`conversations/${chat!.id}/approvals`)).find(({ status }) => status === "pending"));
  expect(approval).toMatchObject({ tool: "write_note", input: { text: "From Sam" } });
  await app.send({ type: "approval.answer", approvalId: approval.id, decision: "reject" });
  await until(() => openmeet.state.said.length === 8 || undefined);
});

it("keeps private messages private, stays quiet after stop, and says so when it cannot answer", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const openmeet = await fakeOpenMeet();
  const app = await dual(await folder(openmeet.url), ({ system, said, last }) => {
    if (system.includes(background)) return say("Found it.");
    if (said.includes("Fail")) return { error: "no model", transient: false };
    if (said.includes("limits")) return say(said.includes("asked you a question") && said.includes("<limits>\nOnly the date\n</limits>") ? "The date is set." : "?");
    if (said.includes("Look again")) openmeet.set({ question: undefined }); // someone says stop
    return last ? say("Looking.") : call({ name: "hand_off", input: { task: "Look" } });
  });
  openmeet.set({ meeting: "m1", messages: ["Check the <budget>"] });
  await until(() => openmeet.state.said.length === 2 || undefined);
  expect(new Set(openmeet.state.said.map(({ tool, text }) => `${tool}: ${text}`))).toEqual(new Set(["message_operator: Looking.", "message_operator: Found it."]));

  openmeet.set({ question: { question_id: "q1", question: "Look again" } });
  const [chat] = await app.chats();
  await until(async () => (await app.runs(chat!.id)).filter(({ status }) => status === "finished").length === 4 || undefined);
  openmeet.set({ question: { question_id: "q2", question: "Fail" } });
  await until(() => openmeet.state.said.length === 3 || undefined);
  expect(openmeet.state.said[2]).toMatchObject({ text: "Sorry, I can't answer that right now.", question_id: "q2" });

  openmeet.set({ question: { question_id: "q3", question: "When?", answering_for: { person: "Ana", limits: "Only the date" } } });
  await until(() => openmeet.state.said.length === 4 || undefined);
  expect(openmeet.state.said[3]).toMatchObject({ text: "The date is set." });
});

it("goes on in the same chat after a restart, and writes the notes of a meeting that ended meanwhile", async () => {
  const openmeet = await fakeOpenMeet();
  const brain: Brain = ({ system }) => say(system.includes(notes) ? "Notes." : "Yes.");
  const dataDir = await folder(openmeet.url);
  const first = await dual(dataDir, brain);
  openmeet.set({ meeting: "m1", question: { question_id: "q1", question: "Ready?" } });
  await until(() => openmeet.state.said.length === 1 || undefined);
  await first.host.close();
  const second = await dual(dataDir, brain);
  openmeet.set({ question: { question_id: "q2", question: "Still there?" } });
  await until(() => openmeet.state.said.length === 2 || undefined);
  expect(await second.chats()).toHaveLength(1);
  await second.host.close();
  openmeet.set({ meeting: undefined });
  const third = await dual(dataDir, brain);
  const [chat] = await third.chats();
  await until(async () => (await third.replies(chat!.id)).includes("Notes.") || undefined);
  expect((await third.runs(chat!.id)).map(({ origin }) => origin.type)).toEqual(["speech", "speech", "connector"]);
});

it("tells the owner when it never got into the meeting", async () => {
  const openmeet = await fakeOpenMeet();
  openmeet.set({ meeting: "m1", captions: [] });
  const app = await dual(await folder(openmeet.url), ({ said }) => say(said.includes("Nothing was said") && said.includes("failed, timeout_exceeded_waiting_room") ? "Nobody let me in." : "?"));
  const [chat] = await until(async () => { const chats = await app.chats(); return chats.length ? chats : undefined; });
  openmeet.set({ meeting: undefined });
  await until(async () => (await app.replies(chat!.id)).includes("Nobody let me in."));
});

it("takes part once OpenMeet is up, when it starts after the host", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const timers = vi.spyOn(globalThis, "setInterval");
  const early = await fakeOpenMeet();
  await cleanup.pop()!(); // down again, so its port is free
  const app = await dual(await folder(early.url), ({ system, tools }) => say(system.includes(live) ? "Here." : String(tools.includes("openmeet__join_meeting"))));
  const [again] = timers.mock.calls.find(([, every]) => every === 30_000)!;
  const openmeet = await fakeOpenMeet({ port: Number(new URL(early.url).port) });
  openmeet.set({ meeting: "m1", question: { question_id: "q1", question: "Anyone?" } });
  (again as () => void)();
  await until(() => openmeet.state.said.length === 1 || undefined);
  const chat = await app.api<Conversation>("conversations", { title: "Mine" });
  await app.send({ type: "owner.message", conversationId: chat.id, text: "Can you join a call?" });
  await until(async () => (await app.replies(chat.id)).includes("true"));
});

it("says so when OpenMeet is too old to keep private findings private, and takes no part", async () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const openmeet = await fakeOpenMeet({ current: false });
  const app = await dual(await folder(openmeet.url), () => say("Hi."));
  expect(warned).toHaveBeenCalledWith(expect.stringContaining("update OpenMeet"));
  openmeet.set({ meeting: "m1", question: { question_id: "q1", question: "Hello?" } });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(await app.chats()).toEqual([]);
});

it("asks before a bot doing a part for another writes in a meeting, and when the owner writes in that chat later", async () => {
  const meet = await fakeOpenMeet();
  const write = call({ name: "openmeet__message_operator", input: { text: "Booked" } });
  const app = await dual(await folder(meet.url), ({ tools, last }) => tools.includes("ask_team")
    ? last ? say("Done.") : call({ name: "ask_team", input: { parts: [{ bot: "Clerk", task: "Tell them it is booked" }] } })
    : last ? say("I could not.") : write);
  const { servers } = await app.api<{ servers: Array<{ name: string; id: string }> }>("abilities");
  const clerk = await app.api<{ id: string }>("counterparts", { id: crypto.randomUUID(), templateId: "custom", templateVersion: 1, name: "Clerk", servers: servers.map(({ name, id }) => ({ name, id })) });
  const chat = await app.api<Conversation>("conversations", { title: "Trip" });
  const lead = await app.send({ type: "owner.message", conversationId: chat.id, text: "Book it and tell them" });
  const [part] = await until(async () => { const parts = await app.api<Array<{ conversationId: string }>>(`runs/${lead.id}/team`); return parts.length ? parts : undefined; });
  const refuse = async () => {
    const asked = await until(async () => (await app.api<Approval[]>(`conversations/${part!.conversationId}/approvals`)).find(({ status }) => status === "pending"));
    expect(asked).toMatchObject({ tool: "openmeet__message_operator", counterpart: { id: clerk.id } });
    await app.send({ type: "approval.answer", approvalId: asked.id, decision: "reject" });
  };
  await refuse();
  await until(async () => (await app.runs(chat.id))[0]!.status === "finished");
  await app.send({ type: "owner.message", conversationId: part!.conversationId, text: "ok, go on" });
  await refuse();
  expect(meet.state.said).toEqual([]);
});

it("gives work to the owner's bots, which ask before they change anything, and keeps OpenMeet's list up to date", async () => {
  const openmeet = await fakeOpenMeet();
  let finish = () => {};
  const held = new Promise<void>((resolve) => { finish = resolve; });
  const app = await dual(await folder(openmeet.url), ({ system, said, tools, last }) => {
    if (system.includes(live)) {
      const asked = said.split(/<(?:question|message)>\n/)[1]!.split("\n")[0]!;
      if (asked === "Tickets please") {
        expect(system).toContain("- Tidy: Ticket organizer.");
        expect(tools).toEqual(["hand_off", "give_to_bot"]);
        return last ? say("I'll have Tidy write them down.") : call({ name: "give_to_bot", input: { bot: "Tidy", title: "Write the tickets", task: "Write three tickets" } });
      }
      if (asked === "Privately") return last ? say("Tidy looks.") : call({ name: "give_to_bot", input: { bot: "Tidy", title: "Budget check", task: "Look at the budget" } });
      if (asked === "Make it four") return last ? say("Four it is.") : call({ name: "change_work", input: { title: "Write the tickets", change: "Four tickets" } });
      if (asked === "Stop the budget") return last ? say("Stopped.") : call({ name: "stop_work", input: { title: "Budget check" } });
      // What the operator asked for privately is not in a prompt whose reply everyone hears.
      return say(`${system.includes("Budget check")} ${system.includes('- "Write the tickets" (Tidy): Waiting for the owner')}`);
    }
    expect(system).toContain(background);
    expect(system).toContain("You are Tidy");
    expect(tools).toContain("remember");
    expect(tools).not.toContain("give_to_bot");
    if (said.includes("Look at the budget")) return async () => { await held; return { text: "Fine." }; };
    if (last) return say(said.includes("Four tickets") ? "Four are written." : "Three are written.");
    return call({ name: "remember", input: { fact: "Tickets" } });
  });
  const tidy = randomUUID();
  await app.api("counterparts", { id: tidy, name: "Tidy", templateId: "ticket-organizer", templateVersion: 1 });
  openmeet.set({ meeting: "m1", question: { question_id: "q1", question: "Tickets please" } });
  const [task] = await until(() => openmeet.state.tasks.length ? openmeet.state.tasks : undefined);
  expect(task).toMatchObject({ title: "Write the tickets", worker: "Tidy", private: false });
  const chat = await until(async () => (await app.chats(tidy)).find(({ title }) => title === "From a meeting: Write the tickets"));
  const pending = () => until(async () => (await app.api<Approval[]>(`conversations/${chat.id}/approvals`)).find(({ status }) => status === "pending"));
  const approval = await pending();
  expect(approval).toMatchObject({ tool: "remember", counterpart: { name: "Tidy" } });
  await until(() => task!.log.includes("Waiting for the owner's yes in OpenDual") || undefined);
  await until(() => openmeet.state.said.length === 1 || undefined);
  expect(openmeet.state.said[0]).toMatchObject({ text: "I'll have Tidy write them down.", question_id: "q1" });

  openmeet.set({ question: { question_id: "q2", question: "How is it going?" }, messages: [] });
  await until(() => openmeet.state.said.length === 2 || undefined);
  expect(openmeet.state.said[1]!.text).toBe("false true");
  // A change from the call: the result comes from the run that made it, and only from that one.
  openmeet.set({ question: { question_id: "q3", question: "Make it four" } });
  await until(async () => (await app.runs(chat.id)).length === 2 || undefined);
  await app.send({ type: "approval.answer", approvalId: approval.id, decision: "approve" });
  await app.send({ type: "approval.answer", approvalId: (await pending()).id, decision: "approve" });
  await until(() => task!.result);
  expect(task).toMatchObject({ status: "done", result: { result: "Four are written.", private: true } });
  await until(() => openmeet.state.said.length === 4 || undefined);
  expect(openmeet.state.said.at(-1)).toMatchObject({ tool: "request_to_speak", text: "Four are written.", private: true });

  // Private work, stopped by its owner.
  openmeet.set({ messages: ["Privately"] });
  const quiet = await until(() => openmeet.state.tasks[1]);
  expect(quiet.private).toBe(true);
  openmeet.set({ question: { question_id: "q4", question: "Anything else?" } });
  await until(() => openmeet.state.said.find(({ question_id: id }) => id === "q4"));
  expect(openmeet.state.said.at(-1)!.text).toBe("false false");
  openmeet.set({ messages: ["Stop the budget"] });
  await until(() => quiet.status === "failed" || undefined);
  expect(quiet.result).toMatchObject({ result: "It was stopped." });
  finish();
});

it("reports slow work of its own, hears a stop from OpenMeet, and reports after a restart and an outage", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const openmeet = await fakeOpenMeet();
  const dataDir = await folder(openmeet.url);
  const brain: Brain = ({ system, said, last }) => {
    if (system.includes(live)) return last ? say("On it.") : call({ name: "hand_off", input: { task: `Slow: ${said.split("<question>\n")[1]!.split("\n")[0]}` } });
    return last ? say("Saved.") : call({ name: "write_note", input: { text: "x" } });
  };
  const first = await dual(dataDir, brain);
  openmeet.set({ meeting: "m1", question: { question_id: "q1", question: "One" } });
  const one = await until(() => openmeet.state.tasks[0]);
  expect(one).toMatchObject({ title: "Slow: One", private: false });
  expect(one.worker).toBeUndefined();
  one.status = "stopped";
  const [chat] = await first.chats();
  const work = async (app: typeof first) => (await app.runs(chat!.id)).filter(({ origin }) => origin.type === "hand_off");
  await until(async () => (await work(first))[0]?.outcome === "stopped" || undefined);

  openmeet.set({ question: { question_id: "q2", question: "Two" } });
  const two = await until(() => openmeet.state.tasks[1]);
  await until(() => two.log.length || undefined); // Progress is told only once the task ID is saved.
  await first.host.close();
  openmeet.set({ down: true });
  const second = await dual(dataDir, brain);
  await until(async () => (await work(second))[1]?.outcome === "done" || undefined); // taken up where it was
  await until(() => openmeet.state.said.find(({ text }) => text === "Saved."));
  expect(two.status).toBe("running");
  openmeet.set({ down: false, meeting: undefined }); // the call is over by now
  await until(() => two.status === "done" || undefined);
  expect(two.result).toMatchObject({ result: "Saved.", failed: false });
});

it("lists work again after a restart when OpenMeet's answer got lost, but never in another meeting", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const openmeet = await fakeOpenMeet();
  const dataDir = await folder(openmeet.url);
  let finish!: () => void;
  let held = new Promise<void>((resolve) => { finish = resolve; });
  const brain: Brain = ({ system, last }) => {
    if (system.includes(live)) return last ? say("On it.") : call({ name: "hand_off", input: { task: "Compare <a> and <b>" } });
    return async () => { await held; return { text: "Saved." }; };
  };
  openmeet.set({ lost: true, meeting: "m1", question: { question_id: "q1", question: "One" } });
  const first = await dual(dataDir, brain);
  const one = await until(() => openmeet.state.tasks[0]);
  await first.host.close();
  // Someone asked for a change meanwhile. OpenMeet tells that once, with the first wait.
  openmeet.set({ lost: false, taskNews: [{ task_id: one.task_id, status: "running", messages: ["Add <c>"] }] });
  const second = await dual(dataDir, brain);
  await until(async () => (await Promise.all((await second.chats()).map(({ id }) => second.api<Array<{ text: string }>>(`conversations/${id}/messages`))))
    .flat().some(({ text }) => /Add (<|&lt;)c>/.test(text)) || undefined);
  finish();
  await until(() => one.status === "done" || undefined);
  expect(one).toMatchObject({ request: "Compare <a> and <b>", result: { result: "Saved." } });
  expect(openmeet.state.tasks).toHaveLength(1);

  // The same again, but by the time the host is back the Dual is in another call.
  held = new Promise((resolve) => { finish = resolve; });
  openmeet.set({ lost: true, question: { question_id: "q2", question: "Two" } });
  await until(() => openmeet.state.tasks[1]);
  await second.host.close();
  finish();
  openmeet.state.tasks.pop(); // It never got there.
  openmeet.set({ lost: false, meeting: "m2", question: { question_id: "q3", question: "Hello?" } });
  const third = await dual(dataDir, ({ system }) => say(system.includes(live) ? "Hi." : "Done."));
  await until(() => openmeet.state.said.find(({ question_id: id }) => id === "q3"));
  await until(async () => (await Promise.all((await third.chats()).map(({ id }) => third.runs(id)))).flat().every(({ status }) => status === "finished") || undefined);
  expect(openmeet.state.tasks).toHaveLength(1);
});

it("keeps the chat of a meeting that is going on, and lets it be deleted once the notes are written", async () => {
  const openmeet = await fakeOpenMeet();
  const app = await dual(await folder(openmeet.url), ({ system }) => say(system.includes(notes) ? "Notes." : "Yes."));
  openmeet.set({ meeting: "m1", question: { question_id: "q1", question: "Ready?" } });
  await until(() => openmeet.state.said.length === 1 || undefined);
  const [chat] = await app.chats();
  const remove = () => fetch(`${app.host.url}/v1/conversations/${chat!.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${app.token}` } });
  const refused = await remove();
  expect([refused.status, (await refused.json()).error]).toEqual([409, expect.stringContaining("has not ended")]);
  openmeet.set({ meeting: undefined });
  await until(async () => (await app.replies(chat!.id)).includes("Notes.") || undefined);
  await until(async () => (await app.runs(chat!.id)).every(({ status }) => status === "finished") || undefined);
  expect((await remove()).status).toBe(200);
  expect(await app.chats()).toEqual([]);
});

it("keeps a meeting's chat while a bot still works on something from it, so the bot goes on asking the owner", async () => {
  const openmeet = await fakeOpenMeet();
  const app = await dual(await folder(openmeet.url), ({ system, last }) => {
    if (system.includes(live)) return last ? say("Tidy is on it.") : call({ name: "give_to_bot", input: { bot: "Tidy", title: "Tickets", task: "Write tickets" } });
    if (system.includes(notes)) return say("Notes.");
    return last ? say("Done.") : call({ name: "remember", input: { fact: "Tickets" } });
  });
  const tidy = randomUUID();
  await app.api("counterparts", { id: tidy, name: "Tidy", templateId: "ticket-organizer", templateVersion: 1 });
  openmeet.set({ meeting: "m1", question: { question_id: "q1", question: "Tickets please" } });
  const chat = await until(async () => (await app.chats(tidy))[0]);
  const approval = await until(async () => (await app.api<Approval[]>(`conversations/${chat.id}/approvals`))[0]);
  const [meeting] = await app.chats();
  openmeet.set({ meeting: undefined });
  await until(async () => (await app.replies(meeting!.id)).includes("Notes.") || undefined);
  await until(async () => (await app.runs(meeting!.id)).every(({ status }) => status === "finished") || undefined);
  const remove = () => fetch(`${app.host.url}/v1/conversations/${meeting!.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${app.token}` } });
  const refused = await remove();
  expect([refused.status, (await refused.json()).error]).toEqual([409, expect.stringContaining("A bot is still working")]);
  await app.send({ type: "approval.answer", approvalId: approval.id, decision: "approve" });
  await until(async () => (await app.runs(chat.id)).every(({ status }) => status === "finished") || undefined);
  expect((await remove()).status).toBe(200);
});
