import { z } from "zod";
import { mascotSchema } from "./mascot.ts";

export const DEFAULT_COUNTERPART_ID = "c2486a01-9465-4430-a372-265a564698de";

const factId = z.string().regex(/^[0-9a-f]{32}$/);
export const memoryChangeSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("forget"), factId }),
  z.strictObject({ action: z.enum(["pin", "unpin"]), factId }),
  z.strictObject({ action: z.enum(["share", "revoke"]), factId, recipient: z.uuid() }),
]);
export type MemoryChange = z.infer<typeof memoryChangeSchema>;
export const factSources = ["owner", "learned"] as const;
export type FactSource = (typeof factSources)[number];
export const savedFactsSchema = z.array(z.object({
  id: factId, owner: z.uuid(), text: z.string(), recipients: z.array(z.uuid()),
  source: z.enum(factSources).default("owner"),
  pinned: z.boolean().default(false),
  sourceRunId: z.string().optional(),
  sourceConversationId: z.string().optional(),
  createdAt: z.int().nonnegative().default(0),
  lastUsedAt: z.int().nonnegative().default(0),
  useCount: z.int().nonnegative().default(0),
}));
export type SavedFact = z.infer<typeof savedFactsSchema>[number];

const label = z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u);
const description = z.string().trim().min(1).max(500);
const identity = {
  role: label,
  /** Extra instructions for this bot. How the owner's Dual works and speaks belongs to its identity (dual.ts). */
  style: z.string().trim().max(500),
  responsibilities: z.array(description).max(30),
};
const templateId = z.string().max(64).regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
const version = z.int().positive();
/** How a bot does its job: steps, output, evidence and limits. Copied from its template, then the owner's to edit. */
const playbook = z.string().trim().max(6_000);

// Recommendations are display data. Creating a profile never authorizes a tool.
export const counterpartTemplateSchema = z.strictObject({
  id: templateId,
  version,
  ...identity,
  description,
  suggestedTools: z.array(label).max(30),
  suggestedApps: z.array(label).max(30),
  suggestedRoutines: z.array(description).max(10),
  firstTask: description,
  playbook: playbook.optional(),
});
export type CounterpartTemplate = z.infer<typeof counterpartTemplateSchema>;

export const counterpartColors = ["sky", "coral", "lilac", "lime", "amber"] as const;
const level = z.int().min(0).max(100);

/** Built-in illustrated avatars. Their drawings live with the presences that render them. */
export const counterpartAvatarPresets = [
  "sprout", "orbit", "bloom", "wave", "spark", "moss", "ember", "prism", "ripple", "pebble", "comet", "clover",
  "owl", "cat", "crane", "lantern", "crescent", "moth", "totem", "kite",
] as const;
export type CounterpartAvatarPreset = (typeof counterpartAvatarPresets)[number];
/** A small centre-cropped JPEG, PNG or WebP kept with the profile. It stays well under a single host request. */
export const MAX_AVATAR_DATA_URL = 128 * 1024;
const avatarImagePattern = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const avatarBase64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const avatarBase64Value = (code: number) => code >= 65 && code <= 90 ? code - 65 : code >= 97 && code <= 122 ? code - 71
  : code >= 48 && code <= 57 ? code + 4 : code === 43 ? 62 : code === 47 ? 63 : 0;
const startsWith = (bytes: readonly number[], offset: number, expected: readonly number[]) => expected.every((value, index) => bytes[offset + index] === value);

/** Decodes only the first bytes needed for the file signature, so loading a profile stays cheap. */
function avatarPrefix(base64: string, count: number): number[] {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const total = (base64.length / 4) * 3 - padding;
  const wanted = Math.min(total, count);
  const bytes: number[] = [];
  for (let index = 0; index < base64.length && bytes.length < wanted; index += 4) {
    const a = avatarBase64Value(base64.charCodeAt(index));
    const b = avatarBase64Value(base64.charCodeAt(index + 1));
    const c = avatarBase64Value(base64.charCodeAt(index + 2));
    const d = avatarBase64Value(base64.charCodeAt(index + 3));
    bytes.push((a << 2) | (b >> 4));
    if (bytes.length < wanted) bytes.push(((b & 15) << 4) | (c >> 2));
    if (bytes.length < wanted) bytes.push(((c & 3) << 6) | d);
  }
  return bytes;
}

/** Refuse anything that is not a real raster image: an SVG or a mislabelled file would be active content or just broken. */
export function isAvatarImageDataUrl(value: string): boolean {
  const match = avatarImagePattern.exec(value);
  if (!match || match[2]!.length > MAX_AVATAR_DATA_URL || !avatarBase64Pattern.test(match[2]!)) return false;
  const bytes = avatarPrefix(match[2]!, 12);
  if (bytes.length === 0) return false;
  if (match[1] === "image/jpeg") return startsWith(bytes, 0, [0xff, 0xd8, 0xff]);
  if (match[1] === "image/png") return startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return startsWith(bytes, 0, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, 8, [0x57, 0x45, 0x42, 0x50]);
}

export const counterpartAvatarSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("preset"), id: z.enum(counterpartAvatarPresets) }),
  z.strictObject({ kind: z.literal("upload"), data: z.string().max(MAX_AVATAR_DATA_URL).refine(isAvatarImageDataUrl, "Use a JPEG, PNG or WebP image.") }),
  mascotSchema,
]);
export type CounterpartAvatar = z.infer<typeof counterpartAvatarSchema>;
// Personality as three dials: gentle (0) to direct (100), brief to thorough, asks first to proposes and acts.
export const traitsSchema = z.strictObject({ tone: level, detail: level, initiative: level });
export type Traits = z.infer<typeof traitsSchema>;

/** One connected account a counterpart may use. Reading never asks; acting always does, and needs `write`. */
export const appGrantSchema = z.strictObject({
  account: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  app: z.string().regex(/^[a-z0-9_-]{1,64}$/),
  /** What the owner calls the account, so approvals say which one is used. */
  label: label.optional(),
  access: z.enum(["read", "write"]),
});
export type AppGrant = z.infer<typeof appGrantSchema>;
type Login = { id: string; app: string; identity?: string };
/** The address behind a Google connection. Only there is an address one account: it can be in several Slack or Notion workspaces. */
const address = ({ app, identity }: Login) =>
  /^(gmail|google)/.test(app) && identity && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identity) ? identity.toLowerCase() : undefined;
/** Whether two connections are one login, connected twice. */
export const sameLogin = (left: Login, right: Login) =>
  left.id !== right.id && left.app === right.app && address(left) !== undefined && address(left) === address(right);
/** Whether two connections of an app are known to be two people's, or one person's two accounts. */
export const otherLogin = (left: Login, right: Login) =>
  left.app === right.app && Boolean(address(left) && address(right)) && address(left) !== address(right);
/** A grant's name for its account. Composio's made-up ids (gmail_red-castle) were saved as names once, and say nothing. */
export const grantName = ({ app, label }: Pick<AppGrant, "app" | "label">) =>
  label?.startsWith(`${app}_`) && /^[a-z]+-[a-z]+$/.test(label.slice(app.length + 1)) ? undefined : label;
/** One MCP server. The id binds the grant to the configured server as well as its name. */
export const serverGrantSchema = z.strictObject({
  name: z.string().regex(/^[A-Za-z0-9-]{1,32}$/),
  id: z.string().regex(/^[0-9a-f]{32}$/),
});
export type ServerGrant = z.infer<typeof serverGrantSchema>;
export const baseUrlSchema = z.url({ protocol: /^https?$/ }).max(2048)
  .refine((url) => { const parsed = new URL(url); return !parsed.username && !parsed.password; }, "Put credentials in the API key, not the URL.");
/** A model of a counterpart's, or a chat's, own. */
export const configuredModelSchema = z.strictObject({
  kind: z.literal("configured"), modelId: z.string().trim().min(1).max(200),
  provider: z.enum(["anthropic", "openai-compatible", "codex"]).optional(),
  /** Which OpenAI-compatible service. Without it, the one in Settings, or OpenAI when Settings use another provider. */
  baseUrl: baseUrlSchema.optional(),
});
export type ConfiguredModel = z.infer<typeof configuredModelSchema>;
const unique = <T>(key: (item: T) => string) => (items: T[]) => new Set(items.map(key)).size === items.length;

export const counterpartProfileSchema = z.strictObject({
  id: z.uuid(),
  templateId,
  templateVersion: version,
  revision: version,
  name: label,
  ...identity,
  playbook: playbook.optional(),
  /** The area of the owner's work it belongs to. One that no longer exists reads as none. */
  areaId: z.uuid().nullable().optional(),
  model: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("inherit") }),
    configuredModelSchema,
  ]),
  workspace: z.strictObject({
    root: z.string().min(1).max(4096),
    /** A bot with the folder reads and saves in it. "read" is from before that was one switch, and now means the same. */
    access: z.enum(["read", "write"]).transform(() => "write" as const),
  }).nullable().optional(),
  apps: z.array(appGrantSchema).max(50).refine(unique<AppGrant>((item) => item.account), "Grant each account once.").optional(),
  servers: z.array(serverGrantSchema).max(50).refine(unique<ServerGrant>((item) => item.name), "Grant each server once.").optional(),
  /** May search the web and open public pages, under the owner's approval rules. */
  web: z.boolean().optional(),
  /** Its private browser. "auto" uses it when nothing simpler will do, "browser" for any website. Unset is off, except for the default Dual. */
  computer: z.enum(["auto", "browser", "off"]).optional(),
  mode: z.enum(["copilot", "supervised", "autonomous"]),
  status: z.enum(["active", "archived"]),
  /** Paused by the owner: nothing starts until they resume it. */
  paused: z.boolean().optional(),
  /** Most tokens it may use in any 24 hours, read and written together. */
  dailyTokens: z.int().min(1_000).max(1_000_000_000).nullable().optional(),
  color: z.enum(counterpartColors).optional(),
  avatar: counterpartAvatarSchema.optional(),
  traits: traitsSchema.optional(),
});
export type CounterpartProfile = z.infer<typeof counterpartProfileSchema>;
/** Whether and how a counterpart uses its browser. The default Dual uses everything unless the owner turned it off. */
export const computerOf = ({ id, computer }: Pick<CounterpartProfile, "id" | "computer">) => computer ?? (id === DEFAULT_COUNTERPART_ID ? "auto" : "off");

export const counterpartTemplatesSchema = z.array(counterpartTemplateSchema);
export const counterpartProfilesSchema = z.array(counterpartProfileSchema);

const editable = counterpartProfileSchema.pick({
  name: true, role: true, style: true, responsibilities: true, model: true, color: true, avatar: true, traits: true,
  playbook: true, areaId: true,
}).partial();

const grants = {
  workspace: counterpartProfileSchema.shape.workspace,
  apps: counterpartProfileSchema.shape.apps,
  servers: counterpartProfileSchema.shape.servers,
  web: counterpartProfileSchema.shape.web,
  computer: counterpartProfileSchema.shape.computer,
};

/** What the host could let a counterpart use, with roughly how many tokens each adds to every request. */
export const abilitiesSchema = z.object({
  files: z.object({ read: z.int(), write: z.int() }).nullable(),
  web: z.int().nullable(),
  apps: z.object({ read: z.int(), write: z.int() }).nullable(),
  servers: z.array(serverGrantSchema.extend({ tools: z.int(), reads: z.int(), tokens: z.int() })),
});
export type Abilities = z.infer<typeof abilitiesSchema>;

/** What a counterpart used over the last `days`: the owner's messages to it, and the tokens its runs took. */
export const usageSchema = z.object({ days: z.int(), messages: z.int(), inputTokens: z.int(), outputTokens: z.int() });
export type Usage = z.infer<typeof usageSchema>;

/** What each counterpart is doing now, for the sidebar and the Needs you list. */
/** The tool a bot gives parts of a task to other bots with. */
export const ASK_TEAM = "ask_team";
/** Who does what in one request that was shared out, and how far each is. */
export const teamPartsSchema = z.array(z.object({
  runId: z.uuid(), counterpartId: z.uuid(), name: z.string(), conversationId: z.uuid(), title: z.string(), state: z.enum(["working", "waiting", "done", "failed"]),
}));
export type TeamPart = z.infer<typeof teamPartsSchema>[number];

export const activitySchema = z.array(z.object({
  counterpartId: z.uuid(), conversationId: z.uuid(), title: z.string(), state: z.enum(["waiting", "working"]),
}));
export type Activity = z.infer<typeof activitySchema>[number];

/** Instructions that carry the owner's chosen personality into the system prompt. */
export function traitLines(traits: Traits | undefined): string[] {
  if (!traits) return [];
  const pick = (value: number, low: string, mid: string, high: string) => value < 35 ? low : value > 65 ? high : mid;
  return [
    pick(traits.tone, "Be gentle and encouraging.", "Be friendly and plain.", "Be direct. Lead with the problem."),
    pick(traits.detail, "Keep answers short.", "Give enough detail to act on.", "Be thorough and explain your reasoning."),
    pick(traits.initiative, "Ask before doing anything beyond what was asked.", "Suggest next steps and wait for a yes.",
      "Propose the next action yourself and prepare it, then ask for approval."),
  ];
}

// Reuse the same client-generated id when retrying a create after a lost response.
export const createCounterpartSchema = editable.extend({
  id: z.uuid(), templateId, templateVersion: version, name: label,
  ...grants,
});
export type CreateCounterpart = z.input<typeof createCounterpartSchema>;

/** The tool a Dual proposes another Dual with. Its approval's `input` is a `CounterpartProposal`. */
export const PROPOSE_COUNTERPART = "propose_counterpart";

/**
 * Text the owner can see all of. It becomes the new Dual's instructions, so invisible and direction-control characters
 * are refused; line breaks, and the joiners some scripts and emoji need, are not.
 */
const shown = (text: z.ZodString) => text.regex(/^(?:[^\p{Cc}\p{Cf}]|[\t\r\n]|\u200c|\u200d)*$/u, "Leave out invisible characters.");

/** A Dual suggested in chat. Everything in it is a suggestion: what it may use is only what the owner's choice says. */
export const counterpartProposalSchema = z.strictObject({
  templateId: templateId.describe("The closest job: code-reviewer, bug-investigator, test-writer, status-reporter, ticket-organizer, meeting-follow-up, research-analyst, inbox-sorter, weekly-planner, account-researcher, outreach-writer, feedback-organizer, or custom when none fits"),
  name: label.describe("What it does in two or three words, such as Invoice Tracker. Not a person's name"),
  area: label.optional().describe("The owner's area of work it belongs in, exactly as named in your instructions"),
  role: label.describe("Its job in a few words"),
  style: shown(description).describe("Anything special about how this job is done. Its tone is the owner's Dual's, so leave tone out"),
  responsibilities: z.array(shown(description)).min(1).max(10).describe("What it handles, one duty each"),
  traits: traitsSchema.optional().describe("Leave out. The tone comes from the owner's Dual"),
  access: z.strictObject({
    files: z.preprocess((value) => value === "read" ? "write" : value, z.enum(["none", "write"])).describe("The project folder, to read and save in"),
    web: z.boolean().describe("Public web pages"),
    apps: z.array(appGrantSchema.shape.app).max(10).describe("App names in lower case without spaces, such as gmail or googlecalendar"),
  }).describe("Only what the job needs. The owner decides on each one"),
  routines: z.array(z.strictObject({
    name: label, cron: z.string().trim().min(1).max(120).describe("Five-field cron expression in the owner's time zone"),
    prompt: shown(z.string().trim().min(1).max(2_000)).describe("The task to do each time"),
  })).max(3).default([]).describe("Suggested automations. They are created paused"),
  firstTask: shown(description).describe("A first message the owner could send it"),
  newAnyway: z.boolean().optional().describe("Set only when the owner was told who already has this role and still wants a new Dual"),
});
export type CounterpartProposal = z.infer<typeof counterpartProposalSchema>;

/** The owner's answer to a proposal: its name and role, and exactly what it may use. Left out means no access. */
export const counterpartChoiceSchema = z.strictObject({ name: label, role: label, ...grants });
export type CounterpartChoice = z.infer<typeof counterpartChoiceSchema>;

export const updateCounterpartSchema = editable.extend({
  ...grants,
  revision: version,
  status: counterpartProfileSchema.shape.status.optional(),
  paused: counterpartProfileSchema.shape.paused,
  dailyTokens: counterpartProfileSchema.shape.dailyTokens,
}).refine((input) => Object.keys(input).some((key) => key !== "revision"));
export type UpdateCounterpart = z.input<typeof updateCounterpartSchema>;
