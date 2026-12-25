import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { DesktopApi } from "../src/shared/bridge.ts";
import { DevicesSection } from "../src/renderer/devices.tsx";
import { FolderPicker } from "../src/renderer/folder.tsx";
import { PhoneSection } from "../src/renderer/phone.tsx";
import { matching } from "../src/renderer/settings.tsx";

vi.mock("electron", () => ({ utilityProcess: {} }));
const { browserControl } = await import("../src/main/browsers.ts");

it("leaves what only this computer's own window may choose out of a browser's reach", async () => {
  const own = { setFolder: vi.fn(), addMcpServer: vi.fn(async () => "added"), credential: vi.fn(async () => "state") };
  const ask = (method: string, ...args: unknown[]) => browserControl(own as never, { method, args });
  await expect(ask("setFolder", "C:/Users")).rejects.toThrow("on that computer");
  await expect(ask("addMcpServer", { name: "x", command: "node -v" })).rejects.toThrow("by web address");
  for (const method of ["constructor", "__proto__", "restart"]) await expect(ask(method)).rejects.toThrow();
  expect(own.setFolder).not.toHaveBeenCalled();
  expect(own.addMcpServer).not.toHaveBeenCalled();
  expect(await ask("addMcpServer", { name: "x", url: "https://example.com" })).toBe("added");
  expect(await ask("credential", "anthropic", undefined)).toBe("state");
});

it("offers other devices in the app only, and names this computer rightly in their browsers", () => {
  const ids = (browser: boolean) => matching("", false, browser).flatMap(({ sections }) => sections.map(({ id }) => id));
  expect(ids(false)).toContain("devices");
  expect(ids(true)).not.toContain("devices");
  expect(matching("laptop")[0]!.sections.map(({ id }) => id)).toEqual(["devices"]);
  expect(renderToStaticMarkup(<DevicesSection api={{} as DesktopApi} />)).toContain("your other computers");

  const api = { onDesktop: true, signOut: async () => {} } as unknown as DesktopApi;
  expect(renderToStaticMarkup(<PhoneSection api={api} server="your computer" />)).toContain("straight from your phone to your computer");
  const folder = renderToStaticMarkup(<FolderPicker api={api} folder={{ path: "C:/work", own: false, unavailable: null }} changed={() => {}} />);
  expect(folder).toContain("open Settings in OpenDual on your computer");
  expect(folder).not.toContain("<input");
  expect(folder).not.toContain("<button");
});
