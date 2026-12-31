// What the owner manages on whichever computer runs their Dual: its keys, apps, MCP servers, project folder and phones.
// The desktop app does this to its own host directly, and to a server's host through /v1/control.
import { z } from "zod";

const credentialStateSchema = z.object({
  source: z.enum(["stored", "environment", "missing"]),
  available: z.boolean(),
  /** For a stored OpenAI-compatible key: the only server origin it is sent to. */
  origin: z.string().optional(),
});
const appsStateSchema = z.object({
  key: credentialStateSchema,
  connections: z.array(z.object({ id: z.string(), app: z.string(), status: z.string(), alias: z.string().nullable(), identity: z.string().optional() })),
  /** Composio could not be reached, or did not accept the key. */
  error: z.string().optional(),
});
const appToolSettingSchema = z.object({
  slug: z.string(), name: z.string(), description: z.string(), readOnly: z.boolean(),
  /** The class it runs under: the owner's when `chosen`, else the one Composio suggests. */
  class: z.enum(["read", "write", "external"]), chosen: z.boolean(),
});
const mcpServersSchema = z.array(z.object({
  name: z.string(),
  /** The web address, or the command line. */
  target: z.string(),
  kind: z.enum(["url", "command"]),
  /** A token is saved for it. */
  signedIn: z.boolean(),
}));
export const phoneDevicesSchema = z.array(z.object({
  id: z.string(), name: z.string().nullable(), status: z.enum(["pending", "paired"]),
  pairedAt: z.number().nullable(), expiresAt: z.number().nullable(), lastSeenAt: z.number().nullable(),
}));
export const phoneStateSchema = z.object({
  enabled: z.boolean(), running: z.boolean(), urls: z.array(z.string()), devices: phoneDevicesSchema, error: z.string().nullable(),
});
/** A pairing code to show. The QR modules carry the device key, so only the owner's own window may get this. */
export const pairingViewSchema = z.object({
  deviceId: z.string(), urls: z.array(z.string()), expiresAt: z.number(),
  qr: z.object({ size: z.int().positive().max(177), dark: z.array(z.boolean()) }),
});
const updateStateSchema = z.object({
  /** What runs now. Null when it runs from source. */
  version: z.string().nullable(),
  /** The newest release. Null when GitHub could not be asked. */
  latest: z.string().nullable(),
  available: z.boolean(),
  /** Whether startUpdate works here. If not, `manual` is what the owner types. */
  button: z.boolean(), manual: z.string().optional(),
  running: z.boolean(), percent: z.number().optional(),
  problem: z.string().optional(),
});

/** Every control, and what it answers. */
export const controlResults = {
  credential: credentialStateSchema, saveKey: credentialStateSchema,
  apps: appsStateSchema, saveAppsKey: appsStateSchema, disconnectApp: appsStateSchema,
  searchApps: z.array(z.object({ slug: z.string(), name: z.string(), description: z.string() })),
  /** The sign-in page to open in the owner's browser. */
  connectApp: z.string(),
  appTools: z.array(appToolSettingSchema), setAppToolClass: z.null(),
  mcpServers: mcpServersSchema, removeMcpServer: mcpServersSchema,
  addMcpServer: z.object({ servers: mcpServersSchema, tools: z.number() }),
  /** The folders a server's project folder can be. Empty where any folder may be chosen. */
  folders: z.array(z.string()), setFolder: z.null(),
  phone: phoneStateSchema, setPhone: phoneStateSchema, revokePhone: phoneStateSchema,
  pairPhone: pairingViewSchema, cancelPairing: z.null(),
  update: updateStateSchema, startUpdate: updateStateSchema,
};
export type ControlMethod = keyof typeof controlResults;
export type ControlResult<M extends ControlMethod> = z.infer<(typeof controlResults)[M]>;

export const controlRequestSchema = z.strictObject({
  method: z.enum(Object.keys(controlResults) as [ControlMethod, ...ControlMethod[]]),
  args: z.array(z.unknown()).max(3),
});
/** `started` names one run of the host, so whoever asked for a restart can tell when the next one answers. */
export const startedSchema = z.object({ started: z.string() });
export const controlResponseSchema = startedSchema.extend({ value: z.unknown(), restarting: z.boolean() });

export type CredentialState = z.infer<typeof credentialStateSchema>;
export type AppsState = z.infer<typeof appsStateSchema>;
export type AppToolSetting = z.infer<typeof appToolSettingSchema>;
export type McpServerInfo = z.infer<typeof mcpServersSchema>[number];
export type PhoneState = z.infer<typeof phoneStateSchema>;
export type UpdateState = z.infer<typeof updateStateSchema>;
export type PairingView = z.infer<typeof pairingViewSchema>;
