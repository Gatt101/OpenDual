import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MAX_FACTS } from "../src/memory.ts";
import { SqliteStore } from "../src/sqlite-store.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0)) await step();
});

async function storeWithConversation() {
  const dir = await mkdtemp(join(tmpdir(), "opendual-memory-"));
  const store = new SqliteStore(join(dir, "host.sqlite"));
  cleanup.push(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  return { store };
}

it("caps saved facts and forgets one by its exact text", async () => {
  const { store } = await storeWithConversation();
  store.memory.remember("Prefers tea");
  expect(store.memory.forget("prefers   TEA")).toBe(true);
  expect(store.memory.recall("tea")).toEqual([]);
  for (let index = 0; index < MAX_FACTS; index++) store.memory.remember(`fact ${index}`);
  expect(() => store.memory.remember("one more")).toThrow(/Forget some/);
});
