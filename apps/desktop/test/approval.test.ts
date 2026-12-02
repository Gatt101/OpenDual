import { expect, it } from "vitest";
import { approvalInput } from "../src/renderer/approval.tsx";

it("shows directional controls in approval inputs as visible JSON escapes", () => {
  const control = String.fromCodePoint(0x202e);
  const input = { text: "Fixture " + control + " note" };
  const displayed = approvalInput(input);
  expect(displayed).toContain("\\u202e");
  expect(displayed).not.toContain(control);
  expect(JSON.parse(displayed)).toEqual(input);
});
