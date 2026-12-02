import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ActionClass, Decision, Settings } from "@opendual/protocol";
import type { CredentialState, DesktopApi } from "../shared/bridge.ts";
import { words } from "./approval.tsx";
import { PhoneSection } from "./phone.tsx";

const classes: Record<ActionClass, string> = { read: "Read", write: "Write", external: "External actions", commitment: "Commitments" };
const classNames = Object.keys(classes) as ActionClass[];
const decisions: Decision[] = ["allow", "ask", "deny"];
const efforts: Settings["effort"][] = ["low", "medium", "high", "xhigh", "max"];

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
    void api.credential().then((value) => {
      if (current) setCredential(value);
    }).catch((error: unknown) => {
      if (current) setFeedback({ text: error instanceof Error ? error.message : "Could not read credential status.", error: true });
    });
    return () => { current = false; };
  }, [api]);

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
      setCredential(await api.saveKey(value));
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
                <label>Model name<input required maxLength={160} value={settings.model} onChange={(event) => setSettings({ ...settings, model: event.target.value })} /></label>
                <label>Effort<select value={settings.effort} onChange={(event) => setSettings({ ...settings, effort: event.target.value as Settings["effort"] })}>
                  {efforts.map((effort) => <option key={effort} value={effort}>{effort === "xhigh" ? "Extra high" : words(effort)}</option>)}
                </select></label>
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
            <legend>Anthropic API key</legend>
            <p className="key-state">{credential?.source === "stored" ? "Encrypted on this device" :
              credential?.source === "environment" ? "Using a key from the environment" : "No key saved"}</p>
            <p className="settings-note">Changing the key restarts the local host and stops active runs.</p>
            <div className="key-row">
              <input type="password" aria-label="New Anthropic API key" autoComplete="off" placeholder="Enter API key" value={key}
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
