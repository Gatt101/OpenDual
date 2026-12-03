import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ActionClass, Decision, ProviderKind, Settings } from "@opendual/protocol";
import type { CredentialState, DesktopApi } from "../shared/bridge.ts";
import { words } from "./approval.tsx";
import { PhoneSection } from "./phone.tsx";

const classes: Record<ActionClass, string> = { read: "Read", write: "Write", external: "External actions", commitment: "Commitments" };
const classNames = Object.keys(classes) as ActionClass[];
const decisions: Decision[] = ["allow", "ask", "deny"];
const efforts: Settings["effort"][] = ["low", "medium", "high", "xhigh", "max"];
const providerNames: Record<ProviderKind, string> = { anthropic: "Anthropic", "openai-compatible": "OpenAI-compatible" };
const servers = [
  ["https://api.openai.com/v1", "OpenAI"], ["https://openrouter.ai/api/v1", "OpenRouter"],
  ["http://localhost:11434/v1", "Ollama"], ["http://localhost:1234/v1", "LM Studio"],
] as const;

export function SettingsDialog({ api, dismiss }: { api: DesktopApi; dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useState<Settings>();
  const [credential, setCredential] = useState<CredentialState>();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();

  useEffect(() => {
    let current = true;
    dialog.current?.showModal();
    void api.settings().then((value) => {
      if (current) setSettings(value);
    }).catch((error: unknown) => {
      if (current) setFeedback({ text: error instanceof Error ? error.message : "Could not load settings.", error: true });
    });
    return () => { current = false; };
  }, [api]);

  // Before settings load (or when the host cannot start) the Anthropic key stays reachable, so a broken key can be replaced.
  const provider = settings?.provider ?? "anthropic";
  useEffect(() => {
    let current = true;
    setCredential(undefined);
    void api.credential(provider).then((value) => {
      if (current) setCredential(value);
    }).catch((error: unknown) => {
      if (current) setFeedback({ text: error instanceof Error ? error.message : "Could not read credential status.", error: true });
    });
    return () => { current = false; };
  }, [api, provider]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      setSettings(await api.saveSettings(settings));
      setFeedback({ text: "Settings saved." });
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "Could not save settings.", error: true });
    } finally {
      setBusy(false);
    }
  }

  async function submitKey(value: string | null) {
    setBusy(true);
    setFeedback(undefined);
    try {
      setCredential(await api.saveKey(provider, value, settings?.baseUrl));
      setKey("");
      if (!settings) setSettings(await api.settings());
      setFeedback({ text: value === null ? "Saved key removed." : "API key stored securely." });
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "Could not update the API key.", error: true });
    } finally {
      setBusy(false);
    }
  }

  const tools = [...new Set(["current_time", "write_note", ...Object.keys(settings?.policy.tools ?? {})])];
  return (
    <dialog ref={dialog} className="settings" aria-labelledby="settings-title" onCancel={dismiss}>
      <header className="settings-heading"><h2 id="settings-title">Settings</h2><button type="button" className="icon-button" aria-label="Close settings" onClick={dismiss}>×</button></header>
      <div className="settings-body">
        {settings ? (
          <form id="owner-settings" onSubmit={(event) => void submit(event)}>
            <fieldset disabled={busy}>
              <legend>Model</legend>
              <div className="settings-grid">
                <label>Provider<select value={settings.provider} onChange={(event) => {
                  // A model name belongs to one provider, so switching asks for a new one instead of sending the old.
                  const next = event.target.value as ProviderKind;
                  if (next !== settings.provider) setSettings({ ...settings, provider: next, model: "" });
                }}>
                  {Object.entries(providerNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                </select></label>
                {settings.provider === "openai-compatible" && <label>Server URL
                  <input type="url" list="provider-servers" maxLength={2048} placeholder={servers[0][0]} value={settings.baseUrl ?? ""}
                    onChange={(event) => {
                      const { baseUrl: _, ...rest } = settings;
                      setSettings(event.target.value ? { ...rest, baseUrl: event.target.value } : rest);
                    }} />
                  <datalist id="provider-servers">{servers.map(([url, name]) => <option key={url} value={url}>{name}</option>)}</datalist>
                </label>}
                <label>Model name<input required maxLength={160} value={settings.model} onChange={(event) => setSettings({ ...settings, model: event.target.value })} /></label>
                {settings.provider === "anthropic" && <label>Effort<select value={settings.effort} onChange={(event) => setSettings({ ...settings, effort: event.target.value as Settings["effort"] })}>
                  {efforts.map((effort) => <option key={effort} value={effort}>{effort === "xhigh" ? "Extra high" : words(effort)}</option>)}
                </select></label>}
              </div>
            </fieldset>
            <fieldset disabled={busy}>
              <legend>Owner policy</legend>
              {classNames.map((action) => <label key={action} className="policy-row">{classes[action]}
                <select value={settings.policy.classes[action]} onChange={(event) => setSettings({
                  ...settings, policy: { ...settings.policy, classes: { ...settings.policy.classes, [action]: event.target.value as Decision } },
                })}>{decisions.map((value) => <option key={value} value={value}>{words(value)}</option>)}</select>
              </label>)}
            </fieldset>
            <fieldset disabled={busy}>
              <legend>Tool overrides</legend>
              {tools.map((tool) => <label key={tool} className="policy-row">{words(tool)}
                <select value={Object.hasOwn(settings.policy.tools ?? {}, tool) ? settings.policy.tools?.[tool] : ""}
                  onChange={(event) => {
                    const value = event.target.value as Decision | "";
                    const overrides = { ...settings.policy.tools };
                    if (value) Object.defineProperty(overrides, tool, { value, enumerable: true, configurable: true, writable: true });
                    else delete overrides[tool];
                    setSettings({ ...settings, policy: { ...settings.policy, tools: overrides } });
                  }}>
                  <option value="">Use class policy</option>{decisions.map((value) => <option key={value} value={value}>{words(value)}</option>)}
                </select>
              </label>)}
            </fieldset>
          </form>
        ) : !feedback && <p>Loading settings…</p>}
        {credential && (
          <fieldset disabled={busy}>
            <legend>{providerNames[provider]} API key</legend>
            <p className="key-state">{credential?.source === "stored" ? `Encrypted on this device${credential.origin ? `, sent only to ${credential.origin}` : ""}` :
              credential?.source === "environment" ? "Using a key from the environment" :
              provider === "openai-compatible" ? "No key saved. Local servers such as Ollama need none." : "No key saved"}</p>
            <p className="settings-note">Changing the key restarts the local host and stops active runs.</p>
            <div className="key-row">
              <input type="password" aria-label={`New ${providerNames[provider]} API key`} autoComplete="off" placeholder="Enter API key" value={key}
                maxLength={4096} disabled={!credential?.available} onChange={(event) => setKey(event.target.value)} />
              <button type="button" className="button button-line" disabled={!key.trim() || !credential?.available} onClick={() => void submitKey(key)}>Save key</button>
            </div>
            {credential?.source === "stored" && <button type="button" className="quiet-button" onClick={() => void submitKey(null)}>Remove saved key</button>}
            {credential && !credential.available && <p className="inline-error">Secure storage is unavailable on this device.</p>}
          </fieldset>
        )}
        <PhoneSection api={api} />
      </div>
      <footer className="settings-footer">
        {feedback && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "inline-error" : ""}>{feedback.text}</p>}
        <button type="submit" className="button button-green" form="owner-settings" disabled={!settings || busy}>Save settings</button>
      </footer>
    </dialog>
  );
}
