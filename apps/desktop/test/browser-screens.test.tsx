import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DEFAULT_COUNTERPART_ID } from "@opendual/protocol";
import { FolderPicker } from "../src/renderer/folder.tsx";
import { Rail } from "../src/renderer/rail.tsx";
import type { DesktopApi } from "../src/shared/bridge.ts";
import { notRunning } from "../src/renderer/status.tsx";
import { SignInPage } from "../src/web/sign-in.tsx";

const nothing = () => {};

it("shows the one server a browser is signed in to, without others to switch to", () => {
  const rail = (switchComputer?: () => void) => renderToStaticMarkup(<Rail api={{} as DesktopApi} profiles={[]} who={DEFAULT_COUNTERPART_ID} activity={[]} recent={[]} seen={() => 0} conversations={[]} selected={null}
    connection="live" unseen={0} inboxOpen={false} inbox={nothing} routines={nothing} switchTo={nothing} openChat={nothing} newChat={nothing} renameChat={nothing} deleteChat={nothing} exportChat={nothing} create={nothing} dual={null} openDual={nothing}
    edit={nothing} archive={nothing} settings={nothing} usage={nothing} addComputer={nothing} switchComputer={switchComputer}
    computers={{ active: "server", servers: [{ id: "server", name: "your server", target: "dual.example" }] }} />);
  expect(rail()).toContain("Connected to your server");
  expect(rail()).not.toContain("This computer");
  expect(rail(nothing)).toContain("This computer");
});

it("lets a browser name the project folder, since it has no window onto the server's disk", () => {
  const folder = { path: "/srv/opendual/site", own: false } as const;
  const picker = (api: Partial<DesktopApi>) => renderToStaticMarkup(<FolderPicker api={api as DesktopApi} folder={folder as never} changed={nothing} />);
  expect(picker({ signOut: async () => {} })).toContain("full path on the server");
  expect(picker({})).not.toContain("full path on the server");
});

it("asks for a code by name, and says why the last one did not work", () => {
  const html = renderToStaticMarkup(<SignInPage problem="That code is wrong." done={nothing} />);
  expect(html).toContain('<label for="code">Code</label>');
  expect(html).toMatch(/role="alert">That code is wrong\.</);
  expect(html).toContain("sudo docker compose exec web opendual-web link");
});

it("says once that OpenDual is off, with the reason when there is one", () => {
  expect(notRunning("OpenDual is not running on this server. Start it there, then try again.")).toBe("OpenDual is not running on this server. Start it there, then try again.");
  expect(notRunning("OpenDual can't be reached. Check your connection.")).toBe("OpenDual can't be reached. Check your connection.");
  expect(notRunning("The port is taken.")).toBe("OpenDual is not running: The port is taken.");
  expect(notRunning()).toBe("OpenDual is not running: unknown error");
});
