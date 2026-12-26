import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DEFAULT_COUNTERPART_ID, type CounterpartProfile, type Dual } from "@opendual/protocol";
import type { DesktopApi } from "../src/shared/bridge.ts";
import { areaProblem, voiceSample } from "@opendual/conversation";
import { DualPage } from "../src/renderer/dual.tsx";
import { Rail } from "../src/renderer/rail.tsx";

const coding = "6f1c1c7e-8f0a-4f43-9d55-2f6e3f0f2a10";
const planning = "6f1c1c7e-8f0a-4f43-9d55-2f6e3f0f2a11";
const dual: Dual = {
  revision: 1, profession: "senior-engineer", title: "Senior engineer", standards: "Evidence first.", never: "Never promise a date.",
  voice: { tone: 80, detail: 20, initiative: 50 }, areas: [{ id: coding, name: "Coding" }, { id: planning, name: "Planning" }],
};
const bot = (id: string, name: string, areaId?: string): CounterpartProfile => ({
  id, templateId: "code-reviewer", templateVersion: 1, revision: 1, name, role: name, style: "", responsibilities: ["Review"],
  model: { kind: "inherit" }, mode: "copilot", status: "active", ...(areaId && { areaId }),
});
const profiles = [bot(DEFAULT_COUNTERPART_ID, "Dual"), bot(coding, "Code reviewer", coding), bot(planning, "Older bot")];
const nothing = () => {};
const rail = (state: Dual | null) => renderToStaticMarkup(<Rail api={{} as DesktopApi} profiles={profiles} who={DEFAULT_COUNTERPART_ID} activity={[]} recent={[]} seen={() => 0} conversations={[]} selected={null}
  connection="live" unseen={0} inboxOpen={false} inbox={nothing} routines={nothing} switchTo={nothing} openChat={nothing} newChat={nothing} renameChat={nothing} exportChat={nothing} deleteChat={nothing} create={nothing} dual={{ dual: state, fresh: false }} openDual={nothing}
  edit={nothing} archive={nothing} settings={nothing} usage={nothing} computers={undefined} switchComputer={nothing} addComputer={nothing} />);

it("lists the Dual first, then each area with its bots, then the bots from before areas", () => {
  const html = rail(dual);
  const order = ["Senior engineer", ">Coding<", "Code reviewer", ">Planning<", "No bots yet", "Other bots", "Older bot"].map((text) => html.indexOf(text));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

it("starts a new chat from any bot's own row", () => {
  const html = rail(dual);
  for (const { name } of profiles) expect(html).toContain(`aria-label="New chat with ${name}"`);
  expect(html).not.toContain(">New chat<");
});

it("keeps every bot in view before the Dual is set up", () => {
  const html = rail(null);
  expect(html).toContain("Set up your Dual");
  expect(html).toContain("Code reviewer");
  expect(html).toContain("Older bot");
});

it("changes how it sounds with the voice", () => {
  expect(voiceSample({ tone: 85, detail: 20, initiative: 20 })).toBe("This isn't ready. The save can fail silently.");
  expect(voiceSample({ tone: 20, detail: 85, initiative: 85 })).toMatch(/^This is close.*nothing records it\. I've prepared the fix/);
});

it("shows who the Dual is and refuses areas that cannot be told apart", () => {
  const html = renderToStaticMarkup(<DualPage api={{} as DesktopApi} dual={dual} profiles={profiles} dismiss={nothing} saved={nothing} reload={nothing} />);
  expect(html).toContain('value="Senior engineer"');
  expect(html).toContain("Never promise a date.");
  expect(html).toContain("1 bot<");
  expect(areaProblem([{ name: "Coding" }, { name: " coding " }])).toContain("same name");
  expect(areaProblem([{ name: " " }])).toContain("name");
  expect(areaProblem([])).toContain("at least one");
  expect(areaProblem(dual.areas)).toBe("");
});
