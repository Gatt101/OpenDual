const blockedLaunch = new Set(["NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"]);
const blockedWithSavedKey = new Set([
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS", "NODE_TLS_REJECT_UNAUTHORIZED",
]);

export function workerEnvironment(source: NodeJS.ProcessEnv, savedKey?: string): NodeJS.ProcessEnv {
  const environment = Object.fromEntries(Object.entries(source).filter(([key]) => {
    const name = key.toUpperCase();
    return !blockedLaunch.has(name) && (savedKey === undefined || !blockedWithSavedKey.has(name));
  }));
  if (savedKey !== undefined) {
    environment.ANTHROPIC_API_KEY = savedKey;
    environment.ANTHROPIC_BASE_URL = "https://api.anthropic.com";
  }
  return environment;
}

export function credentialRedactor(environment: NodeJS.ProcessEnv): (message: string) => string {
  const secrets = [environment.ANTHROPIC_API_KEY, environment.ANTHROPIC_AUTH_TOKEN]
    .filter((value): value is string => Boolean(value))
    .sort((left, right) => right.length - left.length);
  return (message) => secrets.reduce((safe, secret) => safe.replaceAll(secret, "[redacted]"), message);
}
