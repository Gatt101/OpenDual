// Offering a connection in a chat. The host's tool and the desktop's card both read the model's words through here, so a
// card can only ever be for an app or server in OpenDual's own lists, never for an address the model or a page made up.
import { z } from "zod";
import { appGroups, catalogApps, type CatalogApp } from "./app-catalog.ts";
import { mcpPresets, type McpPreset } from "./mcp-catalog.ts";

export const CONNECT_APP = "connect_app";

const names = z.array(z.string().trim().min(1).max(80)).max(6).default([]);
export const connectInputSchema = z.strictObject({
  apps: names.describe("Apps by name, such as Outlook or Google Drive"),
  servers: names.describe("MCP servers by name. Only when the owner asks for an MCP server, or no app does the job"),
});

/** Only an app in OpenDual's own list can be connected from a chat. */
export const catalogSlugSchema = z.string().refine((slug) => catalogApps.has(slug));
/** How an app stands for one bot. `usable`: the bot may use an account of it that works. Never which account. */
export const appConnectionSchema = z.object({ state: z.enum(["no-key", "none", "expired", "connected"]), usable: z.boolean() });
export type AppConnectionState = z.infer<typeof appConnectionSchema>;
/** The app's own sign-in page. */
export const signInPageSchema = z.object({ url: z.url({ protocol: /^https$/ }) });

export type Connectable = { kind: "app"; app: CatalogApp } | { kind: "server"; server: McpPreset };

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Other names people use for an app in the list. */
const alsoCalled: Record<string, string> = { office365: "microsoft_365", googlemail: "gmail", gcal: "googlecalendar", gdrive: "googledrive" };
/** "GitHub MCP server" and "Slack workspace" name GitHub and Slack. */
const bare = (name: string) => name.replace(/(?:\s+(?:mcp|server|account|workspace|app))+$/i, "");

/** An app by its name only, never by a part of a word or a description: "SAP" must not offer WhatsApp. */
function appNamed(name: string): CatalogApp | undefined {
  const apps = [...catalogApps.values()];
  const called = (words: string) => catalogApps.get(alsoCalled[words] ?? "") ?? apps.find((app) => plain(app.name) === words || plain(app.slug) === words);
  const words = plain(bare(name));
  if (!words) return undefined;
  const exact = called(plain(name)) ?? called(words) ?? called(words.replace(/^(?:microsoft|ms)(?=.)/, "")) ?? called(words.replace(/^ms(?=.)/, "microsoft"));
  if (exact) return exact;
  // "Teams" is Microsoft Teams, but "Drive" could be two apps, so that one is asked about.
  const makers = ["microsoft", "google"].flatMap((maker) => called(maker + words) ?? []);
  return makers.length === 1 && apps.filter((app) => plain(app.name).includes(words)).length === 1 ? makers[0] : undefined;
}
const serverNamed = (name: string) => [plain(name), plain(bare(name))].map((words) => mcpPresets.find((server) => plain(server.title) === words || plain(server.name) === words)).find(Boolean);

/** What the owner may have meant: each word of `name` starts a word in what is said about the app or server. */
function near(name: string): string[] {
  const words = bare(name).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const fits = (text: string) => { const said = text.toLowerCase().split(/[^a-z0-9]+/); return words.length > 0 && words.every((word) => said.some((other) => other.startsWith(word))); };
  const inside = plain(bare(name)); // OneDrive for "Drive"
  return [
    ...appGroups.flatMap(({ label, apps }) => apps.filter((app) => fits(`${app.name} ${app.about} ${label}`) || (inside.length > 3 && plain(app.name).includes(inside)))).slice(0, 10).map((app) => app.name),
    ...mcpPresets.filter((server) => fits(`${server.title} ${server.about}`)).slice(0, 4).map(({ title }) => `${title} (MCP server)`),
  ];
}

/** What the words stand for, each once, and the words that name nothing here, with what they could mean. */
export function connectChoices(input: unknown): { found: Connectable[]; unknown: { name: string; near: string[] }[] } {
  const parsed = connectInputSchema.safeParse(input);
  const found = new Map<string, Connectable>();
  const unknown: { name: string; near: string[] }[] = [];
  const add = (name: string, app: CatalogApp | undefined, server: McpPreset | undefined) => {
    if (app) found.set(`app ${app.slug}`, { kind: "app", app });
    else if (server) found.set(`server ${server.name}`, { kind: "server", server });
    else unknown.push({ name, near: near(name) });
  };
  const either = (name: string, server: boolean) => {
    const wanted = server ? serverNamed(name) : undefined;
    const app = wanted ? undefined : appNamed(name);
    add(name, app, wanted ?? (app ? undefined : serverNamed(name)));
  };
  for (const name of parsed.data?.apps ?? []) either(name, /\bmcp\b/i.test(name));
  for (const name of parsed.data?.servers ?? []) either(name, true);
  return { found: [...found.values()], unknown };
}
