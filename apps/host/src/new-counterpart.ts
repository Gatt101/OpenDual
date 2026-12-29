// How a counterpart comes to exist: from the owner's own form, or from a proposal a Dual made in chat. Both end in
// createProfile. A proposal grants nothing: what the new counterpart may use is only what the owner ticked.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { defineTool, type Tool } from "@opendual/core/tools";
import type { ToolSpec } from "@opendual/core/types";
import {
  counterpartProfileSchema, counterpartProposalSchema, DEFAULT_COUNTERPART_ID, mascotFor, PROPOSE_COUNTERPART,
  type Approval, type CounterpartChoice, type CounterpartProfile, type createCounterpartSchema, type Dual, type SetupDual,
} from "@opendual/protocol";
import { z } from "zod";
import { counterpartTemplates } from "./counterpart-templates.ts";
import { RequestError } from "./request-error.ts";
import { validSchedule } from "./scheduling.ts";
import type { SqliteStore } from "./sqlite-store.ts";

/** Active counterparts one install can have, besides the default Dual. */
export const MAX_COUNTERPARTS = 25;

export interface NewCounterpartOptions {
  store: SqliteStore;
  /** The owner's project folder, the only one a counterpart can be given. */
  folder: string | undefined;
  timeZone: () => string;
  now: () => number;
}

const sameRole = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();
const isFull = (store: SqliteStore) =>
  store.listCounterparts().filter(({ id, status }) => id !== DEFAULT_COUNTERPART_ID && status === "active").length >= MAX_COUNTERPARTS;

/** Refuses one more active counterpart when the install is full. */
export function requireRoom(store: SqliteStore): void {
  if (isFull(store)) throw new RequestError(409, `You can have at most ${MAX_COUNTERPARTS} active counterparts. Archive one first.`);
}

/** Refuses an area the owner's Dual does not have. */
export function requireArea(store: SqliteStore, areaId: string | null | undefined): void {
  if (areaId && !store.getDual()?.areas.some(({ id }) => id === areaId)) throw new RequestError(400, "This area no longer exists. Choose another.");
}

/** Whether a repeated setup asks for the bot that exists. One with other access must not pass for it. */
const sameBot = (made: CounterpartProfile | undefined, bot: SetupDual["bots"][number]) => made !== undefined && made.templateId === bot.templateId
  && made.areaId === bot.areaId && isDeepStrictEqual(made.workspace ?? null, bot.workspace ?? null) && (made.web ?? false) === (bot.web ?? false);

/**
 * First setup of the owner's Dual: who it is, its areas and its first bots, saved together or not at all. The same
 * request again, after a lost response, finds what the first one made.
 */
export function setUpDual(options: Pick<NewCounterpartOptions, "store" | "folder" | "now">, input: SetupDual): Dual {
  const { store } = options;
  const dual: Dual = { ...input.dual, revision: 1 };
  return store.transaction(() => {
    const existing = store.getDual();
    if (existing) {
      if (isDeepStrictEqual({ ...existing, revision: 1 }, dual) && input.bots.every((bot) => sameBot(store.getCounterpart(bot.id), bot))) return existing;
      throw new RequestError(409, "Your Dual is already set up. Change it on its own page.", "revision-conflict");
    }
    store.saveDual(dual);
    for (const bot of input.bots) {
      const template = counterpartTemplates.find(({ id }) => id === bot.templateId);
      if (!template) throw new RequestError(404, "One of these bots is no longer offered. Start again.");
      const { profile, created } = createProfile(options, { ...bot, templateVersion: template.version, name: template.role });
      if (created) store.createConversation({ id: randomUUID(), title: profile.name, counterpartId: profile.id, createdAt: options.now() });
    }
    return dual;
  });
}

/** Saves a counterpart. The same request again, after a lost response, finds the one it made. */
export function createProfile({ store, folder }: Pick<NewCounterpartOptions, "store" | "folder">, input: z.output<typeof createCounterpartSchema>): { profile: CounterpartProfile; created: boolean } {
  if (input.workspace && input.workspace.root !== folder) {
    throw new RequestError(400, "Choose the configured workspace for a scoped counterpart.", "workspace-not-allowed");
  }
  const template = counterpartTemplates.find((item) => item.id === input.templateId);
  if (!template) throw new RequestError(404, "Not found.");
  requireArea(store, input.areaId);
  if (template.version !== input.templateVersion) throw new RequestError(409, "Refresh the template catalog.");
  const profile = counterpartProfileSchema.parse({
    role: template.role, style: template.style, responsibilities: template.responsibilities, ...(template.playbook && { playbook: template.playbook }),
    model: { kind: "inherit" }, mode: "copilot", status: "active", revision: 1,
    avatar: mascotFor(input), ...input,
  });
  const existing = store.getCounterpart(input.id);
  if (existing) {
    if (input.id !== DEFAULT_COUNTERPART_ID && isDeepStrictEqual(existing, profile)) return { profile: existing, created: false };
    throw new RequestError(409, "This counterpart ID is already in use.");
  }
  requireRoom(store);
  store.createCounterpart(profile);
  return { profile, created: true };
}

/**
 * Creates the counterpart an approval proposed, with the approval's id, its first chat and its suggested automations,
 * which stay paused. An answer without choices (an older phone, the terminal) gives it no access at all.
 */
export function acceptProposal(options: NewCounterpartOptions, approval: Approval, choice?: CounterpartChoice): { choice: CounterpartChoice } {
  const proposal = counterpartProposalSchema.parse(approval.input);
  const chosen = choice ?? { name: proposal.name, role: proposal.role };
  const { store } = options;
  const template = counterpartTemplates.find(({ id }) => id === proposal.templateId);
  if (!template) throw new RequestError(409, "This role is no longer available.");
  const area = store.getDual()?.areas.find(({ name }) => proposal.area && name.toLowerCase() === proposal.area.toLowerCase());
  store.transaction(() => {
    const { profile } = createProfile(options, {
      id: approval.id, templateId: template.id, templateVersion: template.version, style: proposal.style,
      responsibilities: proposal.responsibilities, ...(proposal.traits && { traits: proposal.traits }), ...(area && { areaId: area.id }), ...chosen,
    });
    const now = options.now();
    const chat = store.createConversation({ id: randomUUID(), title: profile.name, counterpartId: profile.id, createdAt: now });
    for (const { name, cron, prompt } of proposal.routines) {
      const routine = store.schedule.createRoutine(chat.id, { name, cron, prompt, timeZone: options.timeZone(), actions: true }, now);
      if (!routine) throw new RequestError(409, `The schedule of "${name}" is not valid.`);
      store.schedule.setEnabled(routine.id, false, now);
    }
  });
  return { choice: chosen };
}

/** What a counterpart may use, in words a model can repeat to the owner. */
function accessOf({ workspace, web, apps = [], servers = [] }: Pick<CounterpartProfile, "workspace" | "web" | "apps" | "servers">): string {
  return [
    ...(workspace ? ["project folder"] : []),
    ...(web ? ["the web"] : []),
    ...apps.map(({ app, label, access }) => `${app}${label ? ` (${label})` : ""}, ${access === "write" ? "read and act" : "read only"}`),
    ...servers.map(({ name }) => `MCP server ${name}`),
  ].join("; ") || "nothing yet";
}

/** Why a proposal should not reach the owner, in words the model can act on. */
function objections({ store, timeZone, now }: NewCounterpartOptions, proposal: z.output<typeof counterpartProposalSchema>): string[] {
  const found: string[] = [];
  if (!counterpartTemplates.some(({ id }) => id === proposal.templateId)) {
    found.push(`templateId must be one of ${counterpartTemplates.map(({ id }) => id).join(", ")}.`);
  }
  const areas = store.getDual()?.areas ?? [];
  if (proposal.area && !areas.some(({ name }) => name.toLowerCase() === proposal.area!.toLowerCase())) {
    found.push(areas.length ? `area must be one of ${areas.map(({ name }) => name).join(", ")}, or left out.` : "Leave area out: the owner has no areas yet.");
  }
  for (const { name, cron } of proposal.routines) {
    if (!validSchedule({ cron, timeZone: timeZone() }, now())) found.push(`The schedule of "${name}" is not a valid five-field cron expression.`);
  }
  if (isFull(store)) found.push(`The owner already has ${MAX_COUNTERPARTS} active Duals, the most allowed. One must be archived first.`);
  const same = store.listCounterparts().filter(({ role }) => sameRole(role, proposal.role));
  const twin = same.find(({ status }) => status === "active") ?? same[0];
  if (twin && !proposal.newAnyway) {
    found.push(twin.status === "archived"
      ? `${twin.name} already had this role and is archived. Offer to bring it back: the owner opens it under Archived in the sidebar and chooses Restore.`
      : `${twin.name} already has this role. Suggest using it.`, "Propose again with newAnyway only if the owner still wants a new one.");
  }
  return found;
}

/** The default Dual's tools for its fellow Duals. Counterparts never get them. */
export function counterpartTools(options: NewCounterpartOptions): Tool[] {
  const { store } = options;
  const { $schema: _, ...schema } = z.toJSONSchema(counterpartProposalSchema, { io: "input" });
  return [
    defineTool({
      name: "list_counterparts", actionClass: "read",
      description: "List the owner's other Duals (counterparts): what each handles, what it may use, and whether it is active, paused or archived. "
        + "Use it to say who handles something, and before proposing a new one.",
      input: z.strictObject({}),
      run: (_input, { signal }) => {
        signal.throwIfAborted();
        const others = store.listCounterparts().filter(({ id }) => id !== DEFAULT_COUNTERPART_ID);
        if (!others.length) return "There are no other Duals yet.";
        return JSON.stringify(others.map((profile) => ({
          name: profile.name, role: profile.role, area: store.getDual()?.areas.find(({ id }) => id === profile.areaId)?.name, handles: profile.responsibilities, mayUse: accessOf(profile),
          status: profile.status === "active" && profile.paused ? "paused" : profile.status,
        })));
      },
    }),
    defineTool({
      name: PROPOSE_COUNTERPART, actionClass: "write", alwaysAsk: "owner",
      description: "Propose a new Dual (counterpart) when the owner asks for one, or asks for someone to handle an ongoing job. Fill everything in yourself from what they said. "
        + "The owner sees a card where they can change its name and role and tick each access separately; nothing you suggest is granted until they do. "
        + "Never say it exists before this returns that it was created.",
      input: counterpartProposalSchema.superRefine((proposal, context) => {
        for (const message of objections(options, proposal)) context.addIssue({ code: "custom", message });
      }),
      // Patterns use Unicode classes that some providers' schema checks refuse. The input is still checked against them.
      inputSchema: JSON.parse(JSON.stringify(schema, (key, value: unknown) => key === "pattern" ? undefined : value)) as ToolSpec["input_schema"],
      run: (proposal, { runId }) => {
        const conversationId = runId && store.getRun(runId)?.conversationId;
        // The host made it when the owner approved, under the approval's id.
        const approval = conversationId ? store.listApprovals(conversationId).findLast((item) => item.runId === runId
          && item.tool === PROPOSE_COUNTERPART && item.status === "approved" && isDeepStrictEqual(item.input, proposal)) : undefined;
        const profile = approval && store.getCounterpart(approval.id);
        if (!profile) throw new Error("It was not created: the owner did not approve it.");
        return [
          `Created ${profile.name} (${profile.role}). It is in the sidebar with its first chat ready.`,
          `It may use: ${accessOf(profile)}. The owner can change this in its Abilities.`,
          ...(proposal.routines.length ? [`Suggested automations, paused until the owner turns them on in Automations: ${proposal.routines.map(({ name }) => name).join(", ")}.`] : []),
        ].join("\n");
      },
    }),
  ];
}
