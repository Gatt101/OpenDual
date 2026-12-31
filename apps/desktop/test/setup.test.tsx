import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { CodexStatus, CounterpartTemplate, DualState, Profession, Settings } from "@opendual/protocol";
import { areaChoices, nameArea, planFor, setupInput, toggleArea, webBots } from "@opendual/conversation";
import type { DesktopApi } from "../src/shared/bridge.ts";
import { tasksFor } from "../src/renderer/identity.tsx";
import { ChatGptConnection } from "../src/renderer/chatgpt.tsx";
import { AreaPicker, onComputer, opensSetup, resumeAt, Setup, stepsFor, TeamFields } from "../src/renderer/setup.tsx";
import { findZones, zoneChoices, zoneLabel } from "../src/renderer/time-zone.tsx";
import { TwoCircles } from "../src/renderer/two-circles.tsx";
import type { View } from "../src/renderer/view.tsx";

const settings: Settings = {
  provider: "anthropic", model: "claude-test", effort: "high", setupDone: false,
  policy: { classes: { read: "allow", write: "ask", external: "ask", commitment: "ask" }, approvalTimeoutMs: 120_000 },
};
const api = {} as DesktopApi;
const owner = { name: "Ana", timeZone: "Europe/Ljubljana" };
const render = (initial: Settings, dual: DualState | null = null, view: View = "advanced") => renderToStaticMarkup(<Setup view={view} chooseView={() => {}} api={api} initial={initial} dual={dual} computer={null} finish={() => {}} />);
const newId = () => crypto.randomUUID();
/** Setup was left at the model step, on this computer and on the server. */
const leftAtModel = () => vi.stubGlobal("localStorage", { getItem: (key: string) => ["opendual.setup", "opendual.setup.server"].includes(key) ? "model" : null });
afterEach(() => vi.unstubAllGlobals());
const unnamed: DualState = { dual: null, fresh: true };

it("starts with the owner, asks for no account, then asks what they do", () => {
  const fresh = render(settings, unnamed);
  expect(fresh).toContain("First, who are you?");
  expect(fresh).toContain("What are you working on?");
  expect(fresh).toContain("No account and no sign-up");
  expect(fresh).toContain("Step 1 of 9");
  expect(fresh).toContain("Not awake yet");
  // How much to show comes before the questions it can leave out.
  expect(render({ ...settings, owner }, unnamed)).toContain("How much do you want to see?");
  expect(render({ ...settings, owner }, unnamed, "easy")).toContain("Step 2 of 5");
  leftAtModel();
  // A host from before Duals had an identity still gets its model.
  const resumed = render({ ...settings, owner });
  expect(resumed).toContain("Hi Ana. Give your Dual a mind.");
  expect(resumed).toMatch(/circle-name"[^>]*>Ana</);
  // Nothing to go on with until there is a key.
  expect(resumed).toMatch(/type="submit"[^>]*disabled=""/);
});

it("opens on the kind of model already saved, with a custom server's address", () => {
  leftAtModel();
  const picked = (initial: Partial<Settings>) => /checked=""\/><span><strong>([^<]+)/.exec(render({ ...settings, owner, ...initial }))?.[1];
  expect(picked({})).toBe("An API key");
  expect(picked({ provider: "codex", model: "default" })).toBe("ChatGPT subscription");
  expect(picked({ provider: "openai-compatible", baseUrl: "http://localhost:11434/v1" })).toBe("A model on this computer");
  const onServer = renderToStaticMarkup(<Setup view="advanced" chooseView={() => {}} api={api} initial={{ ...settings, owner }} dual={null} computer="server" finish={() => {}} />);
  expect(onServer).toContain("A model on your server");
  expect(onServer).not.toContain("this computer");
  const custom = { provider: "openai-compatible", baseUrl: "https://llm.example/v1", model: "qwen3" } as const;
  expect(picked(custom)).toBe("An API key");
  expect(render({ ...settings, owner, ...custom })).toContain("https://llm.example/v1");
});

it("asks a server that already has a model only what it does not know, and can be put off", () => {
  const server = render({ ...settings, owner, setupDone: true }, unnamed);
  expect(server).toContain("Step 1 of 6");
  expect(server).toContain("Ana, what do you do?");
  expect(server).toContain("Not now");
});

it("opens by itself for a fresh server until it is put off, and keeps progress apart for each computer", () => {
  const ready = { ...settings, owner, setupDone: true };
  expect(opensSetup(ready, unnamed, false)).toBe(true);
  expect(opensSetup(ready, unnamed, true)).toBe(false);
  expect(opensSetup(ready, { dual: null, fresh: false }, false)).toBe(false);
  expect(opensSetup(settings, null, true)).toBe(true);
  expect(onComputer("key", "a")).not.toBe(onComputer("key", "b"));
  expect(onComputer("key", null)).toBe("key");
});

it("resumes where setup stopped, but never at the first job before there are bots", () => {
  const all = ["profile", "work", "areas", "way", "team", "model", "connect", "first"] as const;
  const plan = planFor(engineer, newId);
  const at = (saved: string | null, kept: typeof plan | undefined = plan, steps: Parameters<typeof resumeAt>[0] = all) => resumeAt(steps, { ...settings, owner }, kept, saved);
  expect(at("team")).toBe("team");
  expect(at("first")).toBe("connect");
  expect(resumeAt(all, { ...settings, owner }, undefined, "first")).toBe("work");
  expect(resumeAt(all, { ...settings, owner }, undefined, "areas")).toBe("work");
  expect(at("first", plan, ["profile", "model", "connect", "first"])).toBe("first"); // they exist by then
  expect(resumeAt(all, settings, plan, "team")).toBe("profile");
  const easy = stepsFor(false, true, "easy");
  expect(at(null, plan, easy)).toBe("view");
  expect(at("view", undefined, easy)).toBe("view");
  expect(at("first", plan, easy)).toBe("model"); // the Dual is made right after it
  expect(at("team", plan, easy)).toBe("work"); // a step this view leaves out
});

const engineer: Profession = {
  id: "senior-engineer", title: "Senior engineer", description: "Builds software.", standards: "Evidence first.",
  areas: [{ name: "Coding", jobs: ["code-reviewer", "test-writer"] }, { name: "Planning", jobs: ["status-reporter"] }],
};

it("ticks the first job in each area and sends only ticked bots, able to read and save if their job uses files", () => {
  const plan = planFor(engineer, newId);
  expect(plan.bots.map(({ job, on }) => [job, on])).toEqual([["code-reviewer", true], ["test-writer", false], ["status-reporter", true]]);
  const off = setupInput(plan, "/work");
  expect(off.bots.map(({ templateId }) => templateId)).toEqual(["code-reviewer", "status-reporter"]);
  for (const bot of off.bots) expect(Object.keys(bot).sort()).toEqual(["areaId", "id", "templateId"]);
  // The same ids each time, so asking again after a lost answer creates nothing twice.
  expect(setupInput(plan, "/work")).toEqual(off);
  const jobs = [{ id: "code-reviewer", suggestedTools: ["read_file", "write_file"] }, { id: "status-reporter", suggestedTools: [] }];
  const [reviewer, reporter] = setupInput(plan, "/work", jobs).bots;
  expect(reviewer).toMatchObject({ workspace: { root: "/work", access: "write" } });
  expect(reviewer).not.toHaveProperty("web"); // web pages wait for the owner's tick
  expect(reporter).not.toHaveProperty("workspace");
  expect(setupInput(plan, null, jobs).bots[0]).not.toHaveProperty("workspace");
  // Bots that need web pages share one box. One still ticked from before must not get them while the box shows off.
  const web = ["code-reviewer", "status-reporter"].map((id) => ({ id, suggestedTools: ["web_fetch"] }));
  const some = { ...plan, bots: plan.bots.map((bot, index) => ({ ...bot, web: index === 0 })) };
  expect(webBots(some, web).on).toBe(false);
  for (const bot of setupInput(some, null, web).bots) expect(bot).not.toHaveProperty("web");
  const every = { ...plan, bots: plan.bots.map((bot) => ({ ...bot, web: true })) };
  expect(webBots(every, web).on).toBe(true);
  expect(setupInput(every, null, web).bots.map((bot) => bot.web)).toEqual([true, true]);
  expect(setupInput(every, null, jobs).bots[0]).not.toHaveProperty("web"); // its job needs none
  // Removing an area takes its bots with it.
  expect(setupInput({ ...plan, areas: plan.areas.slice(1) }, null).bots.map(({ templateId }) => templateId)).toEqual(["status-reporter"]);
  // Another line of work changes the suggestions, not the rules and voice already chosen.
  expect(planFor({ ...engineer, id: "sales" }, newId, { ...plan, never: "Never send." })).toMatchObject({ profession: "sales", never: "Never send." });
  expect(planFor({ ...engineer, id: "other", title: "Something else" }, newId).title).toBe("");
});

it("offers areas to tick, this profession's first, and takes ones the owner names", () => {
  const seller: Profession = { ...engineer, id: "sales", title: "Sales", areas: [{ name: "Open deals", jobs: ["status-reporter", "code-reviewer"] }, { name: "planning", jobs: [] }] };
  const all = [seller, engineer];
  const plan = planFor(engineer, newId);
  const shown = (current: typeof plan) => areaChoices(all, current).map(({ name, id }) => [name, Boolean(id)]);
  expect(shown(plan)).toEqual([["Coding", true], ["Planning", true], ["Open deals", false]]);

  const added = { ...plan, ...toggleArea(plan, areaChoices(all, plan)[2]!, newId) };
  expect(shown(added)[2]).toEqual(["Open deals", true]);
  expect(added.bots.slice(-2).map(({ job, on }) => [job, on])).toEqual([["status-reporter", true], ["code-reviewer", false]]);
  const removed = { ...added, ...toggleArea(added, areaChoices(all, added)[0]!, newId) };
  expect(shown(removed)[0]).toEqual(["Coding", false]);
  expect(removed.bots.every(({ areaId }) => removed.areas.some(({ id }) => id === areaId))).toBe(true);

  const own = { ...plan, ...nameArea(all, plan, " Hiring ", newId) };
  expect(shown(own).at(-1)).toEqual(["Hiring", true]);
  expect(nameArea(all, own, "hiring", newId).areas).toEqual(own.areas); // named twice, there once
  expect(nameArea(all, plan, "open deals", newId).bots).toHaveLength(plan.bots.length + 2); // one on offer brings its bots
  expect(renderToStaticMarkup(<AreaPicker professions={all} jobs={[]} plan={own} change={() => {}} own="" setOwn={() => {}} />).match(/checked=""/g)).toHaveLength(3);
});

it("lists time zones by country, and a country's name shows only that country", () => {
  const zones = zoneChoices("Asia/Calcutta", new Date("2026-12-22T05:00:00Z"));
  const found = (query: string) => findZones(zones, query).map(({ country, city }) => `${country}: ${city}`);
  for (const query of ["india", " India ", "calcutta", "kolk"]) expect(found(query)).toEqual(["India: Kolkata"]);
  expect(found("ind")[0]).toBe("India: Kolkata"); // while still typing
  expect(found("france")).toEqual(["France: Paris"]);
  expect(found("uk")).toEqual(["United Kingdom: London"]);
  expect(found("usa")).toContain("United States: New York");
  expect(found("usa").every((zone) => zone.startsWith("United States: "))).toBe(true);
  expect(found("new york")[0]).toBe("United States: New York");
  expect(found("atlantis")).toEqual([]);
  expect(found("")).toHaveLength(zones.length);
  expect(zones.map(({ country }) => country)).toEqual(zones.map(({ country }) => country).sort((left, right) => left.localeCompare(right)));
  expect(zoneLabel("Asia/Calcutta")).toBe("India, Kolkata (GMT+5:30)");
  expect(zoneLabel("Asia/Kolkata")).toBe("India, Kolkata (GMT+5:30)"); // saved by a newer browser or a server
  for (const query of ["turkey", "czech republic", "ivory coast"]) expect(found(query)).toHaveLength(1);
  expect(zoneLabel("Asia/Singapore")).toBe("Singapore (GMT+8)");
  expect(zoneChoices("UTC").find(({ id }) => id === "UTC")).toMatchObject({ country: "UTC", city: "UTC" });
});

it("offers each area's bots by what they do", () => {
  const job = (id: string, role: string): CounterpartTemplate => ({
    id, version: 1, role, style: "", description: `${role} description`, responsibilities: [], suggestedTools: [], suggestedApps: [], suggestedRoutines: [], firstTask: "Go.", playbook: "Steps.",
  });
  const html = renderToStaticMarkup(<TeamFields plan={planFor(engineer, newId)} change={() => {}} jobs={[job("code-reviewer", "Code reviewer"), job("test-writer", "Test writer"), job("status-reporter", "Status reporter")]} />);
  expect(html.match(/checked=""/g)).toHaveLength(2);
  expect(html).toContain("Add another bot to Planning");
  expect(html).toContain("Code reviewer description");
});

it("shows each step of connecting ChatGPT", () => {
  const show = (status: Partial<CodexStatus> | undefined, problem = "", busy = false) => renderToStaticMarkup(<ChatGptConnection api={api} chatGpt={{
    status: status && { found: true, signedIn: null, signingIn: false, problem: null, ...status }, busy, problem, recheck() {}, connect() {}, choose() {}, cancel() {}, disconnect() {},
  }} />);
  expect(show({ found: false })).toContain("Get Codex");
  expect(show({}, "It failed.")).toMatch(/Connect ChatGPT.*It failed\./);
  expect(show({}, "", true)).toMatch(/disabled=""[^>]*>Opening…/);
  expect(show({ signingIn: true })).toContain("Finish in your browser");
  expect(show({ signingIn: true, code: "ABCD-1234" })).toContain("ABCD-1234");
  expect(show({ signedIn: "ana@example.com · Plus plan" })).toMatch(/Connected: ana@example.com · Plus plan.*Use another account.*Disconnect/);
});

it("suggests only tasks the setup can do", () => {
  const labels = (folder: boolean) => tasksFor(folder).map(({ label }) => label);
  expect(labels(true)).toEqual(["Explain my folder", "Set a reminder", "Save a note", "See what it can do"]);
  expect(labels(false)).not.toContain("Explain my folder");
});

it("brings the circles together into the logo, and wakes the Dual once it has a model", () => {
  const centres = (step: number) => [...renderToStaticMarkup(<TwoCircles step={step} name="Maximiliana Wolfeschlegel" place="Ljubljana" model={step > 1 ? "OpenAI" : undefined} />)
    .matchAll(/translateX\(([\d.-]+)px\)/g)].map(([, x]) => Number(x));
  const gaps = [0, 1, 2, 3].map((step) => { const [you, , dual] = centres(step); return dual! - you!; });
  expect(gaps).toEqual([...gaps].sort((a, b) => b - a));
  expect(gaps[0]).toBeGreaterThan(2 * 92); // apart
  expect(gaps[3]).toBe(92); // each reaches the other's centre, like the logo
  const last = renderToStaticMarkup(<TwoCircles step={3} name="Maximiliana Wolfeschlegel" place="Ljubljana" model="OpenAI" folder="project" />);
  expect(last).toContain("data-awake");
  expect(last).toContain("Maximili…");
});
