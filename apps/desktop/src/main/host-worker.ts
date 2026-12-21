import { startHost } from "@opendual/host";
import type { PhoneFacts } from "@opendual/host/self";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import { credentialRedactor } from "@opendual/host/saved-keys";
import type { McpCredential } from "@opendual/host/tools-config";

/** How long the app may take to say how phone access is. */
const PHONE_MS = 5_000;

interface ParentPort {
  postMessage(value: unknown): void;
  on(event: "message", callback: (message: { data: unknown }) => void): void;
  once(event: "message", callback: (message: { data: McpCredential[] }) => void): void;
}

const port = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;
const dataDir = process.argv[2];
if (!port || !dataDir) throw new Error("The OpenDual host requires a desktop session.");

async function run(parent: ParentPort, directory: string, credentials: McpCredential[]) {
  const smoke = process.argv.includes("--smoke-test");
  let closing = false;
  const asked = new Map<number, (value: PhoneFacts | undefined) => void>();
  let next = 0;
  const phone = () => new Promise<PhoneFacts>((resolve, reject) => {
    const id = next++;
    const settle = (value: PhoneFacts | undefined) => {
      clearTimeout(timer);
      asked.delete(id);
      if (value) resolve(value);
      else reject(new Error("Phone access did not answer."));
    };
    const timer = setTimeout(() => settle(undefined), PHONE_MS);
    asked.set(id, settle);
    parent.postMessage({ type: "phone?", id });
  });
  const opening = startHost({
    dataDir: directory,
    port: 0,
    version: process.argv.find((item) => item.startsWith("--app-version="))?.slice("--app-version=".length),
    phone,
    redactProviderError: credentialRedactor(process.env, credentials.map(({ token }) => token)),
    mcpToken: (name, url, encryptedToken) => credentials.find((saved) =>
      saved.name === name && saved.url === url && saved.encryptedToken === encryptedToken)?.token,
    provider: smoke ? scriptedProvider([
      say("I can help."),
      call({ name: "write_note", input: { text: "Desktop smoke fixture" } }),
      say("Note saved."),
    ]) : undefined,
  });
  parent.on("message", ({ data }) => {
    const answer = data as { type?: unknown; id?: number; value?: PhoneFacts } | string;
    if (typeof answer === "object" && answer?.type === "phone") asked.get(answer.id!)?.(answer.value);
    if (data === "stop" && !closing) {
      closing = true;
      void opening.then((host) => host.close()).then(() => process.exit(0), () => process.exit(1));
    }
  });
  try {
    const host = await opening;
    if (!closing) parent.postMessage({ type: "ready", url: host.url });
  } catch (error) {
    parent.postMessage({ type: "error", message: error instanceof Error ? error.message : "Could not start OpenDual host." });
    process.exit(1);
  }
}

port.once("message", ({ data }) => { void run(port, dataDir, data); });
