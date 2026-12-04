import { startHost } from "@opendual/host";
import { call, say, scriptedProvider } from "@opendual/core/providers/scripted";
import type { McpCredential } from "./tools-config.ts";
import { credentialRedactor } from "./worker-environment.ts";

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
  const opening = startHost({
    dataDir: directory,
    port: 0,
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
