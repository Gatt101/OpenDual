import assert from "node:assert/strict";
import { on } from "node:events";
import { readFileSync } from "node:fs";
import { streamEventSchema } from "@opendual/protocol";
import { companionResponseSchema } from "@opendual/protocol/companion";
import { envelopeSchema, newId, open, parsePairingLink, seal } from "@opendual/secure-channel";
import type { PhoneAccess } from "./phone.ts";
import type { HostService } from "./service.ts";
import type { Supervisor } from "./supervisor.ts";

/** Uses the bundled window and the real host without calling a live model. */
export async function desktopSmoke(service: HostService, host: Supervisor, credentialPath: string, phone: PhoneAccess): Promise<void> {
  const conversation = await service.create("Desktop smoke fixture");
  const socket = await (await host.client()).stream({ conversationId: conversation.id });
  const events = on(socket, "message", { close: ["close"], signal: AbortSignal.timeout(14_000) });
  try {
    const initial = await service.send(conversation.id, "Say hello.");
    const write = await service.send(conversation.id, "Save a note.");
    let greeted = false;
    let approved = false;
    let completed = false;
    for await (const [raw] of events) {
      const event = streamEventSchema.parse(JSON.parse(String(raw)));
      if (event.runId === initial.id && event.data.type === "text.delta" && event.data.delta === "I can help.") greeted = true;
      if (event.runId === write.id && event.data.type === "approval.updated" && event.data.approval.status === "pending") {
        const approval = await service.decide(event.data.approval.id, "approve");
        assert.equal(approval.status, "approved");
        approved = true;
      }
      if (event.runId === write.id && event.data.type === "run.updated" && event.data.run.status === "finished") {
        assert.equal(event.data.run.outcome, "done");
        completed = true;
        break;
      }
    }
    assert.ok(greeted && approved && completed);
    const state = await service.conversation(conversation.id);
    assert.ok(state.messages.some((message) => message.role === "assistant" && message.text === "Note saved."));
    const settings = await service.settings();
    assert.equal((await service.saveSettings({ ...settings, effort: "low" })).effort, "low");
    if (process.platform === "win32") {
      assert.equal((await service.credential("anthropic")).available, true);
      const dummy = "desktop-smoke-credential";
      assert.equal((await service.saveKey("anthropic", dummy)).source, "stored");
      assert.ok(!readFileSync(credentialPath).includes(dummy));
      assert.equal((await service.settings()).effort, "low");
    }
    await phoneSmoke(phone, conversation.id);
  } finally {
    socket.close();
  }
}

/** Turns on phone access, pairs a stand-in phone over the encrypted channel, uses it, and removes it. */
async function phoneSmoke(phone: PhoneAccess, conversationId: string): Promise<void> {
  const started = await phone.enable(true);
  assert.ok(started.running, started.error ?? "Phone access did not start.");
  const offer = await phone.offer();
  const pairing = parsePairingLink(offer.link);
  const call = async (payload: object) => {
    const id = newId();
    const response = await fetch(`${pairing.urls[0]}/v1/call`, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(8000),
      body: JSON.stringify(seal(pairing.key, pairing.deviceId, "request", { t: Date.now(), id, ...payload })),
    });
    assert.equal(response.status, 200);
    const reply = companionResponseSchema.parse(open(pairing.key, envelopeSchema.parse(await response.json()), "response"));
    assert.equal(reply.re, id);
    return reply;
  };
  assert.equal((await call({ op: "pair", name: "Smoke phone" })).ok, true);
  assert.ok((await phone.state()).devices.some((device) => device.id === pairing.deviceId && device.status === "paired"));
  const listed = await call({ op: "conversations" });
  assert.ok(listed.ok && Array.isArray(listed.value) && listed.value.some((item: { id?: string }) => item.id === conversationId));
  assert.equal((await phone.revoke(pairing.deviceId)).devices.length, 0);
  assert.equal((await phone.enable(false)).running, false);
}
