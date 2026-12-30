import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { browserInputSchema, type Approval } from "@opendual/protocol";
import { ApprovalCard } from "../src/renderer/approval.tsx";
import { keyOf, taughtTask } from "../src/renderer/computer.tsx";

const press = (key: string, held: Partial<Parameters<typeof keyOf>[0]> = {}) => keyOf({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, altGraph: false, ...held });

it("sends typed letters as text and the rest as keys, and keeps Escape and paste", () => {
  expect(press("a")).toEqual({ kind: "text", text: "a" });
  expect(press("@", { ctrlKey: true, altKey: true, altGraph: true })).toEqual({ kind: "text", text: "@" });
  expect(press("a", { ctrlKey: true })).toEqual({ kind: "key", key: "Control+a" });
  expect(press("Tab", { shiftKey: true })).toEqual({ kind: "key", key: "Shift+Tab" });
  expect(press(" ", { ctrlKey: true })).toEqual({ kind: "key", key: "Control+Space" });
  for (const kept of ["Escape", "Shift", "Dead", "Process"]) expect(press(kept)).toBeUndefined();
  expect(press("v", { ctrlKey: true })).toBeUndefined();
  for (const event of [press("ArrowDown"), press("+", { ctrlKey: true }), press("F5"), press("é"), press("Enter")]) expect(browserInputSchema.safeParse(event).success).toBe(true);
});

it("asks the bot for the steps the owner showed, without empty lines", () => {
  expect(taughtTask("Open https://shop.example/\n\n  Click \"Reports\" \n")).toContain("the way I showed you:\n1. Open https://shop.example/\n2. Click \"Reports\"\n\nPages change");
});

it("offers the browser on a card that needs the owner there", () => {
  const approval = { id: "a", tool: "browser_sign_in", actionClass: "external", input: { site: "mail.example", reason: "Sign in to your mail" }, status: "pending", expiresAt: Date.now() + 60_000 } as unknown as Approval;
  const html = renderToStaticMarkup(<ApprovalCard approval={approval} who="Dev" decide={async () => {}} browse={async () => {}} />);
  for (const text of ["Dev needs you on mail.example", "Sign in to your mail", ">Open browser<", ">Done<"]) expect(html).toContain(text);
  expect(html).not.toContain("Allow all");
});

it("folds a card into one line once it is answered", () => {
  const approval = { id: "a", tool: "act_in_app", actionClass: "external", input: { account: "gmail", action: "GMAIL_SEND_EMAIL" }, status: "approved", expiresAt: 0 } as unknown as Approval;
  const html = renderToStaticMarkup(<ApprovalCard approval={approval} who="Dev" decide={async () => {}} />);
  expect(html).toContain("Approved: send email in Gmail");
  expect(html).toContain("<details>");
  expect(html).not.toContain("<button");
});

it("offers to allow everything in the chat only where the host does, above the one-time answers", () => {
  const approval = { id: "a", tool: "act_in_app", actionClass: "external", input: { account: "gmail", action: "GMAIL_SEND_EMAIL" }, status: "pending", expiresAt: Date.now() + 60_000 } as unknown as Approval;
  const labels = (item: Approval) => [...renderToStaticMarkup(<ApprovalCard approval={item} who="Dev" decide={async () => {}} />).matchAll(/<button[^>]*>([^<]*)</g)].map(([, label]) => label);
  expect(labels({ ...approval, forChat: true })).toEqual(["Allow all for this session", "Don&#x27;t allow", "Allow once"]);
  expect(labels(approval)).toEqual(["Don&#x27;t allow", "Allow once"]);
  const html = renderToStaticMarkup(<ApprovalCard who="Dev" decide={async () => {}} approval={{ ...approval, input: { account: "gmail [ca_nB4Me7fNLLYx]", action: "GMAIL_SEND_EMAIL", arguments: { recipient_email: "sam@example.com" } } }} />);
  // The account's id and the raw request are only in the part that starts closed.
  const [shown, folded] = html.split("<details");
  for (const text of ["Send email in Gmail", "Dev needs your OK", "<dt>To</dt><dd>sam@example.com</dd>"]) expect(shown).toContain(text);
  expect(shown).not.toContain("ca_nB4Me7fNLLYx");
  expect(folded).toContain("ca_nB4Me7fNLLYx");
});
