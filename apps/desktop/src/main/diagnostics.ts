import type { Settings } from "@opendual/protocol";
import type { AppsState, CredentialState, PhoneState } from "../shared/bridge.ts";
import { isLocal, presetOf } from "../shared/model-setup.ts";

export interface DiagnosticsInput {
  version: string;
  versions: { electron?: string; chrome?: string; node?: string };
  os: string;
  home: string;
  host: { running: boolean; error?: string };
  settings?: Settings;
  credential?: CredentialState;
  apps?: AppsState;
  phone?: PhoneState;
}

/**
 * Strips what could identify the owner or unlock an account from free text: their home folder, email addresses,
 * address queries, and anything shaped like a key or token.
 */
export function redact(text: string, home: string): string {
  let result = text;
  if (home.length > 2) result = result.split(home).join("~").split(home.replaceAll("\\", "/")).join("~");
  return result
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, "$1")
    .replace(/\b(Bearer|Basic)\s+\S+/gi, "$1 <redacted>")
    .replace(/[A-Za-z0-9_\-.+/=]{24,}/g, (token) => /^[a-z.]+$/i.test(token) ? token : "<redacted>");
}

/** Where the model runs: a preset's host, or only whether a custom server is on this computer. */
function server(settings: Settings): string {
  const preset = presetOf(settings);
  if (preset.id !== "custom") return preset.name;
  return isLocal(settings.baseUrl) ? "Custom server on this computer" : "Custom server";
}

/** A plain-text report to paste into a bug report: versions and states, never keys, messages, notes or account names. */
export function diagnosticsReport(input: DiagnosticsInput): string {
  const { settings, apps, phone } = input;
  const clean = (error: string) => redact(error, input.home);
  const lines = [
    "OpenDual diagnostics",
    `App: ${input.version} · Electron ${input.versions.electron ?? "?"} · Chrome ${input.versions.chrome ?? "?"} · Node ${input.versions.node ?? "?"}`,
    `System: ${input.os}`,
    `Host: ${input.host.running ? "running" : `not running${input.host.error ? ` (${clean(input.host.error)})` : ""}`}`,
  ];
  if (settings) {
    lines.push(
      `Model: ${server(settings)} · ${settings.model}${settings.fastModel ? ` · fast ${settings.fastModel}` : ""} · effort ${settings.effort}`,
      `Setup: ${settings.setupDone ? "done" : "not finished"} · owner profile ${settings.owner ? "set" : "not set"}`,
      `Approvals: ${Object.entries(settings.policy.classes).map(([kind, decision]) => `${kind} ${decision}`).join(", ")}`,
      `Memory search: ${settings.embeddings ? "by meaning" : "keywords only"}`,
      `Watches: email ${settings.watches?.email ? "on" : "off"}, calendar ${settings.watches?.calendar ? "on" : "off"}`,
    );
    if (settings.provider === "codex") lines.push(`Codex access: ${settings.codexSandbox}`);
  }
  if (input.credential) lines.push(`Model key: ${input.credential.source}${input.credential.available ? "" : " (secure storage unavailable)"}`);
  if (apps) {
    lines.push(`Apps key: ${apps.key.source}${apps.error ? ` · error: ${clean(apps.error)}` : ""}`);
    for (const connection of apps.connections) lines.push(`  ${connection.app}: ${connection.status}`);
  }
  if (phone) {
    lines.push(`Phone access: ${phone.enabled ? "on" : "off"}${phone.running ? ", running" : ""} · ${phone.devices.filter(({ status }) => status === "paired").length} paired`
      + `${phone.error ? ` · error: ${clean(phone.error)}` : ""}`);
  }
  return lines.join("\n");
}
