import { counterpartColors, mascotBodies, mascotEyes, mascotFor, mascotSchema } from "@opendual/protocol";
import { expect, it } from "vitest";
import { drawMascot, mascotLabels, mascotSecond, worn } from "../src/index.ts";

const ids = Array.from({ length: 200 }, (_, index) => `6f1c1c7e-8f0a-4f43-9d55-${String(index).padStart(12, "0")}`);

it("gives a bot the same valid mascot every time, in two different colours", () => {
  for (const id of ids) {
    const mascot = mascotFor({ id, templateId: "custom" });
    expect(mascotFor({ id, templateId: "custom" })).toEqual(mascot);
    expect(mascotSchema.parse(mascot)).toEqual(mascot);
    for (const color of counterpartColors) expect(worn(mascot, color).second).not.toBe(color);
    expect(mascot.move).not.toBe("still");
  }
  expect(mascotFor({ id: ids[0]!, templateId: "inbox-sorter" })).toMatchObject({ body: "loaf", second: "plum" });
});

it("spreads bots the owner makes over every character", () => {
  expect(new Set(ids.map((id) => mascotFor({ id, templateId: "custom" }).body)).size).toBe(mascotBodies.length);
  expect(new Set(ids.map((id) => JSON.stringify(mascotFor({ id, templateId: "custom" })))).size).toBeGreaterThan(100);
});

it("refuses a mascot with an unknown part", () => {
  const mascot = mascotFor({});
  expect(mascotSchema.safeParse({ ...mascot, body: "mouse" }).success).toBe(false);
  expect(mascotSchema.safeParse({ ...mascot, hat: "beanie" }).success).toBe(false);
});

it("draws every character with every pair of eyes inside the grid, its eyes left of the slice", () => {
  for (const body of mascotBodies) for (const eyes of mascotEyes) {
    const drawing = drawMascot({ body, eyes });
    expect(JSON.stringify(drawing)).not.toMatch(/NaN|undefined|null/);
    const [x, y] = drawing.eyesAt;
    expect(x > 18 && x < 38 && y > 24 && y < 42, `${body}: ${x}, ${y}`).toBe(true);
  }
  expect(Object.keys(mascotLabels.body)).toEqual([...mascotBodies]);
  expect(Object.keys(mascotLabels.eyes)).toEqual([...mascotEyes]);
});

it("draws the second piece in ink on a bot whose main colour is the same", () => {
  const mascot = mascotFor({ templateId: "outreach-writer" });
  expect(worn(mascot, "coral")).toEqual({ ...mascot, second: "ink" });
  expect(worn(mascot, "sky")).toBe(mascot);
});

it("turns ink to paper on a dark screen, and leaves the other colours", () => {
  expect(mascotSecond("ink", true)).not.toBe(mascotSecond("ink", false));
  expect(mascotSecond("coral", true)).toBe(mascotSecond("coral", false));
});
