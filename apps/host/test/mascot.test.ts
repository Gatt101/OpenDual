import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptedProvider } from "@opendual/core/providers/scripted";
import { counterpartProfileSchema, counterpartProfilesSchema, DEFAULT_COUNTERPART_ID, MASCOT_HEADER, mascotFor } from "@opendual/protocol";
import { expect, it } from "vitest";
import { readToken } from "../src/config.ts";
import { startHost } from "../src/host.ts";

it("gives new bots a mascot, and an app that cannot draw one the list it can read", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "opendual-mascot-"));
  const host = await startHost({ allowRealApps: false, provider: scriptedProvider([]), dataDir, port: 0 });
  try {
    const call = async (path: string, app: "new" | "old", method = "GET", body?: object) => {
      const response = await fetch(`${host.url}/v1/counterparts${path}`, {
        method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(6000),
        headers: { Authorization: `Bearer ${readToken(dataDir)}`, ...(body && { "Content-Type": "application/json" }), ...(app === "new" && { [MASCOT_HEADER]: "1" }) },
      });
      expect(response.ok).toBe(true);
      return response.json() as Promise<unknown>;
    };
    const input = { id: randomUUID(), templateId: "inbox-sorter", templateVersion: 1, name: "Inbox", color: "coral" };
    const mascot = mascotFor(input);
    expect(counterpartProfileSchema.parse(await call("", "new", "POST", input)).avatar).toEqual(mascot);
    // The same request again finds the bot it made.
    expect(counterpartProfileSchema.parse(await call("", "new", "POST", input)).avatar).toEqual(mascot);
    // Bots from before mascots keep the picture they had: nothing is written into them.
    const list = counterpartProfilesSchema.parse(await call("", "new"));
    expect(list.find(({ id }) => id === DEFAULT_COUNTERPART_ID)).not.toHaveProperty("avatar");

    for (const seen of [...await call("", "old") as object[], await call(`/${input.id}`, "old")]) expect(seen).not.toHaveProperty("avatar");
    // An older app sends back the picture it drew itself with every edit.
    expect(await call(`/${input.id}`, "old", "PUT", { revision: 1, name: "Mail", avatar: { kind: "preset", id: "crane" } })).not.toHaveProperty("avatar");
    expect(await call(`/${input.id}`, "new")).toMatchObject({ name: "Mail", avatar: mascot });
    // A picture its owner uploads there is a real choice.
    const upload = { kind: "upload", data: "data:image/png;base64,iVBORw0KGgo=" };
    expect(await call(`/${input.id}`, "old", "PUT", { revision: 2, avatar: upload })).toMatchObject({ avatar: upload });
    const chosen = { ...mascot, body: "pear" };
    expect(await call(`/${input.id}`, "new", "PUT", { revision: 3, avatar: chosen })).toMatchObject({ avatar: chosen });
  } finally {
    await host.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
