import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { CodexStatus, Settings } from "@opendual/protocol";
import type { DesktopApi } from "../src/shared/bridge.ts";
import { tasksFor } from "../src/renderer/identity.tsx";
import { ChatGptConnection } from "../src/renderer/chatgpt.tsx";
import { Setup } from "../src/renderer/setup.tsx";
import { TwoCircles } from "../src/renderer/two-circles.tsx";

const settings: Settings = {
  provider: "anthropic", model: "claude-test", effort: "high", setupDone: false,
  policy: { classes: { read: "allow", write: "ask", external: "ask", commitment: "ask" }, approvalTimeoutMs: 120_000 },
};
const api = {} as DesktopApi;
const owner = { name: "Ana", timeZone: "Europe/Ljubljana" };
const render = (initial: Settings) => renderToStaticMarkup(<Setup api={api} initial={initial} finish={() => {}} />);

it("starts with the owner, asks for no account, and resumes at the model once the owner is saved", () => {
  const fresh = render(settings);
  expect(fresh).toContain("First, who are you?");
  expect(fresh).toContain("No account and no sign-up");
  expect(fresh).toContain("Step 1 of 4");
  expect(fresh).toContain("Not awake yet");
  const resumed = render({ ...settings, owner });
  expect(resumed).toContain("Hi Ana. Give your Dual a mind.");
  expect(resumed).toMatch(/circle-name"[^>]*>Ana</);
  // Nothing to go on with until there is a key.
  expect(resumed).toMatch(/type="submit"[^>]*disabled=""/);
});

it("opens on the kind of model already saved, with a custom server's address", () => {
  const picked = (initial: Partial<Settings>) => /checked=""\/><span><strong>([^<]+)/.exec(render({ ...settings, owner, ...initial }))?.[1];
  expect(picked({})).toBe("An API key");
  expect(picked({ provider: "codex", model: "default" })).toBe("ChatGPT subscription");
  expect(picked({ provider: "openai-compatible", baseUrl: "http://localhost:11434/v1" })).toBe("A model on this computer");
  const custom = { provider: "openai-compatible", baseUrl: "https://llm.example/v1", model: "qwen3" } as const;
  expect(picked(custom)).toBe("An API key");
  expect(render({ ...settings, owner, ...custom })).toContain("https://llm.example/v1");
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
