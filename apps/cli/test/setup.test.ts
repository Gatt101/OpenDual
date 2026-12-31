import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { scriptedProvider } from "@opendual/core/providers/scripted";
import { startHost } from "@opendual/host";
import { counterpartProfilesSchema, dualStateSchema, settingsSchema } from "@opendual/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connect } from "../src/host-chat.ts";
import { KeyFile } from "../../host/src/key-file.ts";
import { zonesOf } from "../src/places.ts";
import { setup, type Prompts } from "../src/setup.ts";

const fakeCodex = fileURLToPath(new URL("../../host/test/fake-codex.mjs", import.meta.url));
let dataDir: string;
let host: Awaited<ReturnType<typeof startHost>>;
let restarts: number;
/** What the model service was sent. */
let calls: Array<{ url: string; key: string | null; model?: string }>;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "opendual-setup-"));
  restarts = 0;
  calls = [];
  // Setup puts the key in its own process, so these are put back after each test.
  for (const name of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENDUAL_OPENAI_KEY_ORIGIN", "OPENDUAL_OPENAI_KEYS"]) vi.stubEnv(name, "");
  // A server's host that really stops and starts again on its port, as main.ts does.
  const start = async (port: number) => {
    host = await startHost({
      dataDir, port, provider: scriptedProvider([]), tools: [], serverWorkspace: dataDir,
      codex: { command: { file: process.execPath, args: [fakeCodex] }, env: { ...process.env, FAKE_CODEX_LOG: join(dataDir, "codex-log") } },
      manage: { vault: new KeyFile(dataDir), serverRoot: dataDir, restart: () => {
        restarts++;
        void host.close().then(() => start(Number(new URL(host.url).port)));
      } },
    });
  };
  await start(0);
  vi.stubEnv("OPENDUAL_VPS", "1");
  vi.stubEnv("OPENDUAL_DATA_DIR", dataDir);
  vi.stubEnv("OPENDUAL_PORT", new URL(host.url).port);
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const key = request.headers.get("authorization");
    if (request.method === "GET") {
      calls.push({ url: request.url, key });
      return key === "Bearer good-key" ? Response.json({ data: [{ id: "small-model" }, { id: "big-model" }] }) : Response.json({ error: { message: "bad key wrong-key" } }, { status: 401 });
    }
    const { model } = await request.json() as { model: string };
    calls.push({ url: request.url, key, model });
    if (model === "gone-model") return Response.json({ error: { message: "no such model" } }, { status: 404 });
    return new Response(`data: ${JSON.stringify({ id: "1", choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } });
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await host.close();
  await rm(dataDir, { recursive: true, force: true });
});

/** Somebody typing these answers, or with `piped`, a program that sends them. */
function run(args: string[], { answers = [], piped }: { answers?: string[]; piped?: string } = {}) {
  let shown = "";
  const next = async (asked: string) => {
    shown += asked;
    const answer = answers.shift();
    if (answer === undefined) throw new Error(`Nothing left to answer: ${asked}`);
    return answer;
  };
  const prompts: Prompts = { interactive: piped === undefined, say: (text) => { shown += `${text}\n`; }, ask: next, secret: next, piped: async () => piped ?? "" };
  return setup(args, prompts).then(() => shown);
}
const settings = () => connect().request("/v1/settings", settingsSchema);

it("takes a program's answers, tries the model, then saves the key and uses it", async () => {
  const shown = await run(["--service", "groq", "--model", "big-model"], { piped: "good-key\n" });
  expect(shown).toContain("OpenDual now thinks with big-model, from Groq.");
  expect(shown).not.toContain("good-key");
  expect(calls.at(-1)).toEqual({ url: "https://api.groq.com/openai/v1/chat/completions", key: "Bearer good-key", model: "big-model" });
  expect(new KeyFile(dataDir).saved()).toEqual({ "openai-compatible": { "https://api.groq.com": "good-key" } });
  expect(restarts).toBe(1);
  // Nobody gave a name, so the desktop app still opens its setup to ask.
  expect(await settings()).toMatchObject({ provider: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1", model: "big-model", setupDone: false });

  // A new key or model for the same service leaves the rest as the owner chose it. Another service has no such fast model.
  const chosen = { ...await settings(), fastModel: "small-model", effort: "low" as const };
  await connect().request("/v1/settings", settingsSchema, chosen, "PUT");
  await run(["--service", "groq", "--model", "big-model"], { piped: "good-key" });
  expect(await settings()).toEqual(chosen);
  await run(["--service", "mistral", "--model", "big-model"], { piped: "good-key" });
  expect(await settings()).toMatchObject({ effort: "low", policy: chosen.policy });
  expect((await settings()).fastModel).toBeUndefined();

  await run(["--service", "groq", "--model", "small-model", "--name", "Ana", "--time-zone", "Europe/London"], { piped: "good-key" });
  expect(await settings()).toMatchObject({ model: "small-model", setupDone: true, owner: { name: "Ana", timeZone: "Europe/London" } });
});

it("changes nothing when an answer does not work, and says which", async () => {
  const before = await settings();
  await expect(run(["--service", "groq", "--model", "big-model"], { piped: "" })).rejects.toThrow("No API key was given");
  await expect(run(["--service", "groq"], { piped: "good-key" })).rejects.toThrow("Add --model with one of these. Nothing was changed.\nbig-model\nsmall-model");
  await expect(run(["--service", "groq", "--model", "gone-model"], { piped: "good-key" })).rejects.toThrow("Groq does not offer gone-model");
  await expect(run(["--service", "nobody"], { piped: "good-key" })).rejects.toThrow("There is no service called nobody");
  await expect(run(["--service", "groq", "--name", "Ana"], { piped: "good-key" })).rejects.toThrow("Give --name and --time-zone together");
  await expect(run(["--service", "groq", "--name", "Ana", "--time-zone", "Mars/Base"], { piped: "good-key" })).rejects.toThrow("A time zone looks like");
  await expect(run([], { piped: "" })).rejects.toThrow("Nobody is here to answer, so give --service.");
  await expect(run(["--service", "groq", "--model", "x".repeat(161)], { piped: "good-key" })).rejects.toThrow("That model name cannot be used. Nothing was changed.");
  const misplaced = await run(["good-key"], { piped: "" }).catch((error: Error) => error.message);
  expect(misplaced).toContain("Check the options.");
  expect(misplaced).not.toContain("good-key");
  const wrong = await run(["--service", "groq"], { piped: "wrong-key" }).catch((error: Error) => error.message);
  expect(wrong).toContain("Check the key");
  expect(wrong).not.toContain("wrong-key");
  expect(await settings()).toEqual(before);
  expect(existsSync(join(dataDir, "keys.json"))).toBe(false);
  expect(restarts).toBe(0);
});

const dual = async () => (await connect().request("/v1/dual", dualStateSchema)).dual;
/** Answers to the first two parts: a name, a place, and the work. */
const ana = ["Ana", "London", "2"];

it("asks a person who they are, what they do, and which service and model", async () => {
  // A place it does not know, a wrong key, then Groq from the longer list with part of a model's name and its number.
  const shown = await run([], { answers: ["", "Ana", "Atlantis", "united kingdom", "9", "2", "3", "wrong-key", "6", "3", "good-key", "BIG", "1", ""] });
  for (const text of ["1 of 4  You", "I don't know that place", "2 of 4  Your work", "2. Founder", "3 of 4  My mind", "Check the key", "3. Groq", "That works. I think with big-model, from Groq.", "4 of 4  Your apps", "Hi Ana. I'm awake, and I stay awake"]) expect(shown).toContain(text);
  expect(shown).not.toMatch(/good-key|wrong-key/);
  expect(await settings()).toMatchObject({ model: "big-model", baseUrl: "https://api.groq.com/openai/v1", setupDone: true, owner: { name: "Ana", timeZone: "Europe/London" } });
  expect(await dual()).toMatchObject({ title: "Founder", areas: [{ name: "Customers" }, { name: "Running the company" }, { name: "Market" }] });
  expect(await connect().request("/v1/counterparts", counterpartProfilesSchema)).toHaveLength(1);

  // Again: Enter keeps each answer, and the Dual is not made twice.
  const settled = await settings();
  const again = await run([], { answers: ["", "", "7", ""] });
  expect(again).toContain("[Ana]");
  expect(again).toContain("I already know: Founder");
  expect(again).toContain("7. Keep what I have");
  expect(await settings()).toEqual(settled);
  expect(await run(["--if-new"])).toBe("");
});

it("keeps what was answered when the model is left for later or setup stops halfway", async () => {
  await expect(run([], { answers: ["Ana", "London"] })).rejects.toThrow("Nothing left to answer");
  expect((await settings()).owner).toEqual({ name: "Ana", timeZone: "Europe/London" });
  expect(await dual()).toBeNull();
  const shown = await run(["--if-new"], { answers: ["", "", "5", "", "Baker", "7", ""] });
  expect(shown).toContain("I can't think until you choose a model");
  expect(await dual()).toMatchObject({ profession: "other", title: "Baker" });
  expect((await settings()).setupDone).toBe(false);
});

it("finds a time zone from a city or a country", () => {
  expect(zonesOf("new york")).toEqual(["America/New_York"]);
  expect(zonesOf("Kolkata")).toEqual(["Asia/Kolkata"]); // under its older name in the system's list
  expect(zonesOf("são paulo")).toEqual(["America/Sao_Paulo"]);
  expect(zonesOf("India")).toHaveLength(1);
  expect(zonesOf("USA").length).toBeGreaterThan(5);
  expect(zonesOf("Europe/London")).toEqual(["Europe/London"]);
  for (const place of ["", " ", "Atlantis", "../etc"]) expect(zonesOf(place)).toEqual([]);
});

it("connects a ChatGPT plan with a code, and needs no key or model", async () => {
  const log = join(dataDir, "codex-log");
  writeFileSync(`${log}.account`, "null");
  setTimeout(() => writeFileSync(`${log}.sign-in`, ""), 5_000); // Late enough that a busy computer has shown the code.
  const shown = await run([], { answers: [...ana, "1", ""] });
  expect(shown).toContain("https://auth.openai.com/codex/device");
  expect(shown).toContain("ABCD-1234");
  expect(shown).toContain("I think with your ChatGPT plan.");
  expect(await settings()).toMatchObject({ provider: "codex", model: "default" });
  await expect(run(["--service", "codex", "--model", "gpt-z"], { piped: "" })).rejects.toThrow("Your ChatGPT plan does not offer gpt-z. It offers: gpt-a, gpt-b.");
}, 20_000);

it("runs as a command, and only on a server", async () => {
  const command = async (args: string[], server: string) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../src/cli.ts", import.meta.url)), "setup", ...args], { env: { ...process.env, OPENDUAL_VPS: server } });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stdin.end();
    const [code] = await once(child, "close") as [number];
    return { code, output };
  };
  const [help, bare, home] = await Promise.all([command(["--help"], "1"), command([], "1"), command([], "")]);
  expect(help).toMatchObject({ code: 0, output: expect.stringContaining("opencode-go") });
  expect(bare).toMatchObject({ code: 1, output: expect.stringContaining("Nobody is here to answer") });
  expect(home).toMatchObject({ code: 1, output: expect.stringContaining("the desktop app does it") });
}, 20_000);
