import { DEFAULT_COUNTERPART_ID as DUAL, proactiveOverviewSchema, type Alert, type Inbox } from "@opendual/protocol";
import type { CompanionClient } from "@opendual/companion-client";
import { expect, it, vi } from "vitest";
import { computer, mount } from "./screens.tsx";
import { lookForNews, placeOf } from "../src/news";
import { AlertBanner, ProactiveOffer, ProactiveSetting } from "../src/Proactive";

const chat = crypto.randomUUID();
const alert: Alert = { id: crypto.randomUUID(), counterpartId: DUAL, conversationId: chat, runId: crypto.randomUUID(), text: "Priya needs the form by 5 PM", from: "Priya <priya@example.com>", at: 5, seen: false, drafted: true };

/** A paired phone whose computer has the alerts given, since only Gmail makes real ones. */
async function telling(alerts: Alert[]) {
  const { client } = await computer();
  const inbox: Inbox = { active: [], recent: [], alerts: [] };
  const answers = vi.fn();
  const call = (async (input: { op: string }) => {
    if (input.op === "inbox") return structuredClone(inbox);
    if (input.op === "answerAlert") return answers(input);
    return client.call(input as { op: "inbox" });
  }) as CompanionClient["call"];
  return { client: { ...client, call }, answers, arrive: () => { inbox.alerts = alerts; } };
}

it("shows a new alert over the app, opens its chat or mutes its sender, and waits while something is being typed", async () => {
  const { client, answers, arrive } = await telling([alert]);
  const open = vi.fn();
  const busy = { current: true };
  const phone = await mount(<AlertBanner client={client} deviceId="home" busy={busy} onOpen={open} />);
  await new Promise((resolve) => setTimeout(resolve, 100)); // the first look is only where to start from
  arrive();
  await phone.comeBack();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(phone.text()).not.toContain("Priya");
  busy.current = false;
  await phone.comeBack();
  await phone.sees(/Priya needs the form by 5 PM[\s\S]*From Priya \(priya@example\.com\)[\s\S]*Reply drafted/);
  await phone.press("Open");
  expect(open).toHaveBeenCalledWith({ deviceId: "home", counterpartId: DUAL, conversationId: chat, title: alert.text });
  expect(phone.text()).not.toContain("Priya");
  await phone.comeBack();
  expect(phone.text()).not.toContain("Priya"); // once
  expect(answers).not.toHaveBeenCalled();
});

it("mutes from the banner, and marks an alert seen when its chat is open", async () => {
  const { client, answers, arrive } = await telling([alert]);
  const phone = await mount(<AlertBanner client={client} deviceId="home" busy={{ current: false }} onOpen={() => {}} />);
  await new Promise((resolve) => setTimeout(resolve, 100));
  arrive();
  await phone.comeBack();
  await phone.press("Not important");
  expect(answers).toHaveBeenLastCalledWith({ op: "answerAlert", alertId: alert.id, action: "mute" });
  await mount(<AlertBanner client={client} deviceId="home" viewing={chat} busy={{ current: false }} onOpen={() => {}} />);
  await expect.poll(() => answers.mock.lastCall?.[0]).toMatchObject({ action: "seen" });
});

it("puts an alert in a notification with its buttons, and keeps none of its words on the phone", async () => {
  const { client, arrive } = await telling([alert]);
  let kept = "";
  const look = () => lookForNews([{ name: "Phone", label: "Home", pairing: { deviceId: "home", urls: [], key: new Uint8Array(32) } }], () => client, { read: async () => kept || null, write: async (text) => { kept = text; } });
  await look();
  arrive();
  expect(await look()).toMatchObject([{ body: alert.text, place: { conversationId: chat, title: alert.text, alertId: alert.id } }]);
  expect(kept).not.toMatch(/Priya|form/);
  expect(await look()).toEqual([]);
});

it("reads which alert a notification is about, also as Android gives it to a closed app", () => {
  const place = { deviceId: "home", counterpartId: DUAL, conversationId: chat, title: "", alertId: alert.id };
  expect(placeOf({ data: place })).toEqual(place);
  expect(placeOf({ dataString: JSON.stringify(place) } as object)).toEqual(place);
  expect(placeOf({ dataString: "{" } as object)).toBeUndefined();
  expect(placeOf(undefined)).toBeUndefined();
});

it("sets what a bot does by itself, and offers nothing without Gmail", async () => {
  const { host, client } = await computer();
  const now = async () => (await host.request("/v1/proactive", proactiveOverviewSchema)).bots.find(({ counterpartId }) => counterpartId === DUAL);
  const phone = await mount(<><ProactiveOffer client={client} name="Dual" /><ProactiveSetting client={client} id={DUAL} name="Dual" /></>);
  await phone.sees("Connect Gmail first");
  expect(phone.text()).not.toContain("watch your email");
  await phone.press("Tell me");
  await phone.sees("What matters to you?");
  await phone.type("What matters to you?", " Customers ");
  await phone.press("Save what matters");
  await expect.poll(now).toMatchObject({ level: "tell", matters: "Customers" });
  await expect.poll(() => phone.text()).not.toContain("Save what matters");
  await phone.press("Off");
  await expect.poll(now).toMatchObject({ level: "off", matters: "Customers" });
});
