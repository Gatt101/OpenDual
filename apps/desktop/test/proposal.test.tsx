import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { approvalPreview, approvalTitle } from "@opendual/conversation";
import type { Approval } from "@opendual/protocol";
import type { DesktopApi } from "../src/shared/bridge.ts";
import { ApprovalCard } from "../src/renderer/approval.tsx";
import { choiceOf } from "../src/renderer/proposal.tsx";

const id = "6f1c1c7e-8f0a-4f43-9d55-2f6e3f0f2a10";
const approval: Approval = {
  id, runId: id, conversationId: id, tool: "propose_counterpart", actionClass: "write", status: "pending",
  createdAt: Date.now(), expiresAt: Date.now() + 60_000, resolvedAt: null,
  input: {
    templateId: "custom", name: "Invoice Tracker", role: "Invoice tracker", style: "Be brief.", traits: { tone: 90, detail: 50, initiative: 90 }, responsibilities: ["Find invoices"],
    access: { files: "read", web: true, apps: ["gmail"] }, routines: [{ name: "Weekly list", cron: "0 9 * * 1", prompt: "List unpaid." }], firstTask: "Find invoices.",
  },
};
const card = (item: Approval) => renderToStaticMarkup(<ApprovalCard approval={item} decide={async () => {}} who="Dual"
  creating={{ api: {} as DesktopApi, folder: "/work", others: [], open: () => {} }} />);

it("shows a proposed Dual with every suggested access off", () => {
  const html = card(approval);
  expect(html).toContain("Dual wants to create a new Dual, Invoice Tracker");
  expect(html).toContain("Find invoices");
  expect(html).toContain("Suggested: Gmail, read and save project files, the web.");
  // Everything the model wrote that takes effect is on the card.
  expect(html).toContain("Be brief. Be direct.");
  expect(html).toContain("Propose the next action yourself");
  expect(html).toContain("Every Monday");
  expect(html).toContain("Create without access");
  expect(html).toMatch(/aria-label="Let [^"]+ read and save files in the project folder"(?![^>]*checked)[^>]*>/); // off until the owner turns it on
  expect(html).not.toContain("checked");
  expect(html).not.toContain("templateId");
});

it("shows whose instructions a proposed bot follows and its area, on every card", () => {
  const item: Approval = { ...approval, input: { ...(approval.input as object), templateId: "outreach-writer", area: "Selling" } };
  expect(card(item)).toContain("outreach writer instructions");
  expect(card(item)).toContain("<dt>Area</dt><dd>Selling</dd>");
  expect(approvalPreview(item).lines).toEqual(expect.arrayContaining(["Area: Selling", expect.stringContaining("outreach writer")]));
  for (const templateId of ["custom", "senior-developer"]) {
    expect(card({ ...approval, input: { ...(approval.input as object), templateId } })).not.toContain("<dt>Follows</dt>");
  }
});

it("shows what was chosen once approved, and opens the new Dual", () => {
  const html = card({ ...approval, status: "approved", choice: { name: "Ivy", role: "Books", web: true } });
  expect(html).toContain("Ivy · Books");
  expect(html).toContain("Open Ivy");
  expect(html).toMatch(/Can use<\/dt><dd>the web/);
});

it("falls back to the plain card for a proposal it cannot read", () => {
  expect(card({ ...approval, input: { name: "Odd" } })).toContain("<dt>Name</dt><dd>Odd</dd>");
});

it("answers with only what was turned on", () => {
  const off = { access: "none" as const, web: false, apps: [], servers: [] };
  expect(choiceOf(" Ivy ", "Books", off, "/work")).toEqual({ name: "Ivy", role: "Books" });
  expect(choiceOf("Ivy", "Books", { ...off, access: "write", web: true }, "/work"))
    .toEqual({ name: "Ivy", role: "Books", workspace: { root: "/work", access: "write" }, web: true });
  expect(choiceOf("Ivy", "Books", { ...off, access: "write" }, null)).not.toHaveProperty("workspace");
});

it("says on the phone that approving there gives no access", () => {
  expect(approvalTitle(approval, "Dual")).toBe("Dual wants to create a new Dual, Invoice Tracker");
  const { kind, lines } = approvalPreview(approval);
  expect(kind).toBe("text");
  expect(lines).toContain("- Weekly list (schedule 0 9 * * 1): List unpaid.");
  expect(lines.at(-1)).toContain("no access to apps, files or the web");
});
