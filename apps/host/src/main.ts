import { localConfig } from "./config.ts";
import { startHost } from "./host.ts";

try {
  const host = await startHost(localConfig());
  console.log(`OpenDual host is listening at ${host.url}`);
  const shutdown = () => { void host.close().catch(() => { process.exitCode = 1; }); };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not start the OpenDual host.");
  process.exitCode = 1;
}
