import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const render = vi.fn((_page: ReactNode) => {});
vi.mock("react-dom/client", () => ({ createRoot: () => ({ render }) }));
vi.mock("../src/renderer/app.tsx", () => ({ App: ({ api }: { api: { onDesktop?: boolean } }) => <p>The app, {api.onDesktop ? "on a computer" : "on a server"}</p> }));

beforeEach(() => { vi.resetModules(); render.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

/** Runs the page's own startup code, as a browser does, and answers what it draws. */
async function opened(answers: Record<string, { status: number; body: object }>) {
  vi.stubGlobal("window", {});
  vi.stubGlobal("document", { getElementById: () => ({}), documentElement: { dataset: {} } });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal("location", { hash: "", pathname: "/" });
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("fetch", async (path: string) => {
    const answer = answers[path];
    if (!answer) throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  });
  await import("../src/web/index.tsx");
  await vi.waitFor(() => expect(render).toHaveBeenCalled());
  return renderToStaticMarkup(render.mock.calls.at(-1)![0]);
}
const place = { "/api/place": { status: 200, body: { value: "desktop" } } };

it("draws the sign-in form, the app once signed in, and what is wrong when OpenDual can't be reached", async () => {
  expect(await opened({ ...place, "/api/session": { status: 401, body: {} } })).toContain("Sign in to OpenDual");
  vi.resetModules();
  render.mockClear();
  expect(await opened({ ...place, "/api/session": { status: 200, body: {} } })).toContain("The app, on a computer");
  vi.resetModules();
  render.mockClear();
  expect(await opened({})).toContain("OpenDual can&#x27;t be reached");
});
