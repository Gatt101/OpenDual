// What became news on the paired computers since this phone last looked: a bot that waits for the owner, or work that finished.
import type { CompanionClient } from "@opendual/companion-client";
import { newsSince } from "@opendual/conversation";
import { inboxSchema, type Inbox } from "@opendual/protocol";
import { z } from "zod";
import type { Computer } from "./computers";

/** The chat a notification opens, and the computer it is on. */
export const placeSchema = z.object({ deviceId: z.string(), counterpartId: z.uuid(), conversationId: z.uuid(), title: z.string(), alertId: z.uuid().optional() });
export type Place = z.infer<typeof placeSchema>;
/**
 * The place a notification names. Android hands a background task the content as it came, with its data still JSON text in
 * `dataString`; everywhere else it is read already.
 */
export function placeOf(content: { data?: unknown } | undefined): Place | undefined {
  const parsed = placeSchema.safeParse(content?.data);
  if (parsed.success) return parsed.data;
  try {
    return placeSchema.safeParse(JSON.parse(String((content as { dataString?: unknown }).dataString))).data;
  } catch {
    return undefined;
  }
}
export interface News { title: string; body: string; place: Place }

/** Where what each computer last said is kept between looks. */
export interface NewsMemory { read(): Promise<string | null>; write(text: string): Promise<void> }

const seenSchema = z.record(z.string(), inboxSchema);

/** Only what telling old from new needs. Titles and alerts are the owner's business and are not kept outside the secure storage. */
const trimmed = ({ active, recent, alerts }: Inbox): Inbox => ({
  active: active.filter(({ state }) => state === "waiting").map((item) => ({ ...item, title: "" })),
  recent: recent.map((item) => ({ ...item, title: "" })),
  ...(alerts && { alerts: alerts.map((item) => ({ ...item, text: "", from: "" })) }),
});

async function remembered(memory: NewsMemory): Promise<z.infer<typeof seenSchema>> {
  try {
    return seenSchema.parse(JSON.parse(await memory.read() ?? "{}"));
  } catch {
    return {}; // looks count from now on again
  }
}

/** Looks at every computer. One looked at for the first time has no news, and one that does not answer is asked again next time. */
export async function lookForNews(computers: readonly Computer[], clientOf: (computer: Computer) => Pick<CompanionClient, "call" | "counterparts">, memory: NewsMemory): Promise<News[]> {
  const before = await remembered(memory);
  const seen: typeof before = {};
  const found = await Promise.all(computers.map(async (computer): Promise<News[]> => {
    const deviceId = computer.pairing.deviceId;
    const last = Object.hasOwn(before, deviceId) ? before[deviceId] : undefined;
    if (last) seen[deviceId] = last;
    try {
      const client = clientOf(computer);
      const now = await client.call({ op: "inbox" });
      const news = last ? newsSince(last, now) : [];
      const people = news.length ? (await client.counterparts().catch(() => undefined))?.counterparts ?? [] : [];
      seen[deviceId] = trimmed(now);
      return news.map(({ text, alert, counterpartId, conversationId }) => ({
        title: people.find(({ id }) => id === counterpartId)?.name ?? "OpenDual", body: text,
        place: { deviceId, counterpartId, conversationId, title: [...now.active, ...now.recent].find((item) => item.conversationId === conversationId)?.title ?? alert?.text ?? "", ...(alert && { alertId: alert.id }) },
      }));
    } catch {
      return [];
    }
  }));
  await memory.write(JSON.stringify(seen));
  return found.flat();
}
