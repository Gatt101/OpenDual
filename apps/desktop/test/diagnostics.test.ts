import { expect, it } from "vitest";
import type { Settings } from "@opendual/protocol";
import { diagnosticsReport, redact } from "../src/main/diagnostics.ts";

const settings: Settings = {
  provider: "openai-compatible", baseUrl: "https://llm.internal.example/v1", model: "qwen3", effort: "high", codexSandbox: "read-only",
  setupDone: true, owner: { name: "Ana Novak", timeZone: "Europe/Ljubljana" },
  policy: { classes: { read: "allow", write: "ask", external: "ask", commitment: "ask" }, approvalTimeoutMs: 120_000 },
};

const home = String.raw`C:\Users\ana`;

it("removes keys, emails, home folders and address queries from error text", () => {
  expect(redact(String.raw`401 for sk-proj-abcdefghijklmnopqrstuvwxyz0123 at C:\Users\ana\AppData`, home)).toBe(String.raw`401 for <redacted> at ~\AppData`);
  expect(redact("C:/Users/ana/notes.md", home)).toBe("~/notes.md");
  expect(redact("ana.novak@example.com got Bearer abc.def from https://x.test/cb?code=secret", home))
    .toBe("<email> got Bearer <redacted> from https://x.test/cb");
});

it("reports states without the owner's name, a private server address, or account names", () => {
  const report = diagnosticsReport({
    version: "0.1.0", versions: { electron: "45", chrome: "140", node: "24" }, os: "win32 10.0 x64", home,
    host: { running: false, error: String.raw`spawn failed in C:\Users\ana\AppData\Roaming\OpenDual` }, settings,
    credential: { source: "stored", available: true, origin: "https://llm.internal.example" },
    apps: { key: { source: "stored", available: true }, connections: [{ id: "ca_1", app: "gmail", status: "ACTIVE", alias: "ana@example.com" }] },
    phone: { enabled: true, running: true, urls: ["http://192.168.1.5:7000"], devices: [], error: null },
  });
  expect(report).toContain(String.raw`Host: not running (spawn failed in ~\AppData\Roaming\OpenDual)`);
  expect(report).toContain("Model: Custom server · qwen3");
  expect(report).toContain("  gmail: ACTIVE");
  for (const secret of ["Ana", "internal.example", "ana@example.com", "192.168"]) expect(report).not.toContain(secret);
});
