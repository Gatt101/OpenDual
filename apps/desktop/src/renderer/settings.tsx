import { useEffect, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import type { ActionClass, CodexStatus, Decision, ModelOption, ProviderKind, Settings } from "@opendual/protocol";
import type { CredentialState, DesktopApi } from "../shared/bridge.ts";
import { words } from "./approval.tsx";
import { PhoneSection } from "./phone.tsx";

const classes: Record<ActionClass, string> = { read: "Read", write: "Write", external: "External actions", commitment: "Commitments" };
const classNames = Object.keys(classes) as ActionClass[];
const decisions: Decision[] = ["allow", "ask", "deny"];
const efforts: Settings["effort"][] = ["low", "medium", "high", "xhigh", "max"];
interface Preset { id: string; name: string; provider: ProviderKind; baseUrl?: string; hint?: string }
/** Every OpenAI-compatible preset is the same provider at a different address, each with its own saved key. */
const presets: Preset[] = [
  { id: "anthropic", name: "Anthropic (Claude)", provider: "anthropic" },
  { id: "codex", name: "Codex (your ChatGPT plan)", provider: "codex" },
  { id: "openai", name: "OpenAI", provider: "openai-compatible", baseUrl: "https://api.openai.com/v1" },
  { id: "openrouter", name: "OpenRouter", provider: "openai-compatible", baseUrl: "https://openrouter.ai/api/v1" },
  { id: "gemini", name: "Google Gemini", provider: "openai-compatible", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { id: "groq", name: "Groq", provider: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1" },
  { id: "deepseek", name: "DeepSeek", provider: "openai-compatible", baseUrl: "https://api.deepseek.com/v1" },
  { id: "mistral", name: "Mistral", provider: "openai-compatible", baseUrl: "https://api.mistral.ai/v1" },
  { id: "xai", name: "xAI (Grok)", provider: "openai-compatible", baseUrl: "https://api.x.ai/v1" },
  { id: "together", name: "Together AI", provider: "openai-compatible", baseUrl: "https://api.together.xyz/v1" },
  { id: "fireworks", name: "Fireworks", provider: "openai-compatible", baseUrl: "https://api.fireworks.ai/inference/v1" },
  { id: "cerebras", name: "Cerebras", provider: "openai-compatible", baseUrl: "https://api.cerebras.ai/v1" },
  { id: "ollama", name: "Ollama (on this computer)", provider: "openai-compatible", baseUrl: "http://localhost:11434/v1", hint: "Runs locally. No key needed." },
  { id: "lmstudio", name: "LM Studio (on this computer)", provider: "openai-compatible", baseUrl: "http://localhost:1234/v1", hint: "Runs locally. No key needed." },
  { id: "custom", name: "Other OpenAI-compatible server", provider: "openai-compatible" },
];
const trim = (url: string | undefined) => url?.replace(/\/+$/, "");
/** The preset that matches saved settings; an unknown address is a custom server. */
function presetOf(settings: Settings): Preset {
  if (settings.provider !== "openai-compatible") return presets.find((preset) => preset.provider === settings.provider)!;
  const url = trim(settings.baseUrl) ?? "https://api.openai.com/v1";
  return presets.find((preset) => preset.baseUrl && trim(preset.baseUrl) === url) ?? presets.at(-1)!;
}

export function SettingsDialog({ api, dismiss }: { api: DesktopApi; dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useState<Settings>();
  const [credential, setCredential] = useState<CredentialState>();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const [custom, setCustom] = useState(false);
  const [models, setModels] = useState<{ list: ModelOption[]; error?: string; loading?: boolean }>({ list: [] });
  // Typing an id by hand instead of picking one, for a model the provider does not list.
  const [typing, setTyping] = useState(false);
  const [codex, setCodex] = useState<CodexStatus>();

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
  const baseUrl = settings?.baseUrl;
  useEffect(() => {
    let current = true;
    setCredential(undefined);
    if (provider === "codex") return;
    void api.credential(provider, baseUrl).then((value) => {
      if (current) setCredential(value);
    }).catch((error: unknown) => {
      if (current) setFeedback({ text: error instanceof Error ? error.message : "Could not read credential status.", error: true });
    });
    return () => { current = false; };
  }, [api, provider, baseUrl]);

  // The models the provider offers (for Codex, the ones your plan offers), so the model can be picked from a list.
  const keyState = credential?.source;
  useEffect(() => {
    let current = true;
    setModels({ list: [], loading: true });
    if (!settings) return;
    const timer = setTimeout(() => {
      void api.models(provider, baseUrl).then((list) => {
        if (current) setModels({ list });
      }).catch((error: unknown) => {
        if (current) setModels({ list: [], error: error instanceof Error ? error.message : "Could not list models." });
      });
    }, 400);
    return () => { current = false; clearTimeout(timer); };
  }, [api, provider, baseUrl, keyState, Boolean(settings)]);

  useEffect(() => {
    let current = true;
    setCodex(undefined);
    if (provider !== "codex") return;
    void api.codexStatus().then((value) => { if (current) setCodex(value); }).catch(() => { if (current) setCodex({ found: false, signedIn: null }); });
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
      if (provider === "codex") return;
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
      <header className="settings-heading"><h2 id="settings-title">Settings</h2><button type="button" className="icon-button" aria-label="Close settings" onClick={dismiss}><X aria-hidden="true" /></button></header>
      <div className="settings-body">
        {settings ? (
          <form id="owner-settings" onSubmit={(event) => void submit(event)}>
            <fieldset disabled={busy}>
              <legend>Model</legend>
              <div className="settings-grid">
                <label>Provider<select value={custom ? "custom" : presetOf(settings).id} onChange={(event) => {
                  const preset = presets.find((item) => item.id === event.target.value)!;
                  const { baseUrl: _, ...rest } = settings;
                  setCustom(preset.id === "custom");
                  // A model name belongs to one provider, so switching asks for a new one instead of sending the old.
                  const model = preset.provider === "codex" ? "default" : "";
                  if (preset.id === "custom") setSettings({ ...settings, provider: "openai-compatible", model });
                  else setSettings({ ...rest, provider: preset.provider, model, ...(preset.baseUrl ? { baseUrl: preset.baseUrl } : {}) });
                }}>
                  {presets.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
                </select></label>
                {(custom || presetOf(settings).id === "custom") && <label>Server URL
                  <input type="url" required maxLength={2048} placeholder="https://example.com/v1" value={settings.baseUrl ?? ""}
                    onChange={(event) => {
                      const { baseUrl: _, ...rest } = settings;
                      setSettings(event.target.value ? { ...rest, baseUrl: event.target.value } : rest);
                    }} />
                </label>}
                {(() => {
                  const codexDefault = settings.provider === "codex";
                  const listed = models.list.some((model) => model.id === settings.model) || (codexDefault && settings.model === "default");
                  // A list to pick from whenever the provider gave one, unless the owner chose to type an id or saved one it does not list.
                  const picking = !typing && (models.list.length > 0 || codexDefault) && (listed || !settings.model);
                  if (picking) {
                    const standard = models.list.find((model) => model.isDefault);
                    return <label>Model<select required value={settings.model} onChange={(event) => {
                      if (event.target.value === "__other__") setTyping(true);
                      else setSettings({ ...settings, model: event.target.value });
                    }}>
                      {!settings.model && <option value="" disabled>{models.loading ? "Loading models…" : "Choose a model"}</option>}
                      {codexDefault && <option value="default">Codex default{standard ? ` (${standard.name ?? standard.id})` : ""}</option>}
                      {models.list.map((model) => <option key={model.id} value={model.id}>
                        {model.name && model.name !== model.id ? `${model.name} · ${model.id}` : model.id}{model.isDefault && !codexDefault ? " (default)" : ""}
                      </option>)}
                      <option value={"__other__"}>Other model ID…</option>
                    </select></label>;
                  }
                  return <label>Model<input required maxLength={160} value={settings.model}
                    placeholder={codexDefault ? "default" : models.list[0]?.id ?? "Model ID"}
                    onChange={(event) => setSettings({ ...settings, model: event.target.value })} />
                    {(models.list.length > 0 || codexDefault) && <button type="button" className="quiet-button" onClick={() => {
                      setTyping(false);
                      if (!listed) setSettings({ ...settings, model: codexDefault ? "default" : "" });
                    }}>Choose from the list</button>}
                  </label>;
                })()}
                {settings.provider !== "openai-compatible" && <label>Effort<select value={settings.effort} onChange={(event) => setSettings({ ...settings, effort: event.target.value as Settings["effort"] })}>
                  {efforts.map((effort) => <option key={effort} value={effort}>{effort === "xhigh" ? "Extra high" : words(effort)}</option>)}
                </select></label>}
                {settings.provider === "codex" && <label>Codex may<select value={settings.codexSandbox}
                  onChange={(event) => setSettings({ ...settings, codexSandbox: event.target.value as Settings["codexSandbox"] })}>
                  <option value="read-only">Read files only</option>
                  <option value="workspace-write">Edit files in the workspace</option>
                </select></label>}
              </div>
              {presetOf(settings).hint && <p className="settings-note">{presetOf(settings).hint}</p>}
              {models.error && <p className="settings-note">Could not load the model list: {models.error}</p>}
              {settings.provider === "codex" && <div className="settings-note">
                <p>{!codex ? "Looking for Codex…" : !codex.found ? "Codex was not found. Install the Codex app, or the codex CLI, and sign in with ChatGPT."
                  : codex.signedIn ? `Codex is ready: ${codex.signedIn}.` : "Codex is installed but not signed in. Open Codex and sign in with ChatGPT."}</p>
                <p>Runs use your own Codex and its sign-in; OpenDual never sees it. Codex uses its own tools inside its sandbox, so your
                  approval policy below does not apply to a Codex run. Reminders are delivered as plain messages, and follow-up drafts need an API-key provider.</p>
              </div>}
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
        {credential && provider !== "codex" && (
          <fieldset disabled={busy}>
            <legend>{settings ? presetOf(settings).name : "Anthropic (Claude)"} API key</legend>
            <p className="key-state">{credential?.source === "stored" ? `Encrypted on this device${credential.origin ? `, sent only to ${credential.origin}` : ""}` :
              credential?.source === "environment" ? "Using a key from the environment" :
              provider === "openai-compatible" ? "No key saved. Local servers such as Ollama need none." : "No key saved"}</p>
            <p className="settings-note">Changing the key restarts the local host and stops active runs.</p>
            <div className="key-row">
              <input type="password" aria-label="New API key" autoComplete="off" placeholder="Enter API key" value={key}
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
