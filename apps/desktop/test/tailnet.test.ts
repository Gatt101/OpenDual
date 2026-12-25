import { spawn } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { TailnetAddress, type RunTailscale } from "../src/main/tailnet.ts";

const status = (state = "Running", name = "laptop.tail1234.ts.net.") => JSON.stringify({ BackendState: state, Self: { DNSName: name } });
let tailnet: TailnetAddress | undefined;
afterEach(() => tailnet?.stop());

/** Stands in for the tailscale program: says what it would, then stays or ends. */
function tailscale(says: { status: string; serve?: string; stays?: boolean }) {
  const asked: string[][] = [];
  const signals: AbortSignal[] = [];
  const run: RunTailscale = (args, signal) => {
    asked.push(args);
    signals.push(signal);
    const serve = args[0] === "serve";
    const code = `process.stdout.write(process.argv[1]);${serve && says.stays ? "setInterval(() => {}, 1000)" : ""}`;
    return spawn(process.execPath, ["-e", code, serve ? says.serve ?? "" : says.status], { signal, stdio: ["ignore", "pipe", "pipe"] });
  };
  tailnet = new TailnetAddress(run, 20);
  return { asked, says, signals };
}
const settled = (state: object) => vi.waitFor(() => expect(tailnet!.state).toMatchObject(state), { timeout: 10_000 });

it("shares the port over https to the owner's own devices only, and stops when told", async () => {
  const { asked, signals } = tailscale({ status: status(), serve: "Available within your tailnet:\n\nhttps://laptop.tail1234.ts.net/\n", stays: true });
  tailnet!.start(4100);
  await settled({ address: "https://laptop.tail1234.ts.net", next: null, error: null });
  expect(asked[1]).toEqual(["serve", "--https=443", "http://127.0.0.1:4100"]); // not funnel, which is public, and not --bg, which stays
  tailnet!.stop();
  expect(signals[1]!.aborted).toBe(true);
  expect(tailnet!.state).toEqual({ address: null, next: null, error: null });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(asked).toHaveLength(2); // and does not start again
  expect(tailnet!.state.error).toBeNull();
}, 20_000);

it("asks for permission on Tailscale's own page", async () => {
  tailscale({ status: status(), serve: "Serve is not enabled on your tailnet.\nTo enable, visit:\n\n https://login.tailscale.com/f/serve?node=abc\n", stays: true });
  tailnet!.start(4100);
  await settled({ address: null, next: { url: "https://login.tailscale.com/f/serve?node=abc" } });
}, 20_000);

it("says what is wrong, and works once that is put right", async () => {
  const { says } = tailscale({ status: status("NeedsLogin"), stays: true });
  tailnet!.start(4100);
  await settled({ error: expect.stringContaining("sign in") });
  says.status = "";
  await settled({ error: expect.stringContaining("isn't running") });
  says.status = status("Running", "");
  await settled({ error: expect.stringContaining("MagicDNS") });
  Object.assign(says, { status: status(), stays: false, serve: "background configuration already exists" });
  await settled({ error: expect.stringContaining("already shares something else") });
  Object.assign(says, { stays: true, serve: "https://laptop.tail1234.ts.net/" });
  await settled({ address: "https://laptop.tail1234.ts.net", error: null });
}, 30_000);
