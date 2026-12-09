import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Activity, Blocks, Cpu, Monitor, Moon, Palette, Plug, ShieldCheck, Smartphone, Sun, X, type LucideIcon } from "lucide-react";
import type { ActionClass, CodexStatus, Decision, ModelOption, Settings } from "@opendual/protocol";
import type { CredentialState, DesktopApi } from "../shared/bridge.ts";
import { AppsSection } from "./apps.tsx";
import { words } from "./approval.tsx";
import { McpSection } from "./mcp.tsx";
import { checkConnection, codexNextStep, errorText, presetOf, presets, webAddress, zones, type Check } from "../shared/model-setup.ts";
import { PhoneSection } from "./phone.tsx";
import { StatusSection } from "./status.tsx";
import { applyTheme, readTheme, type Theme } from "./theme.ts";

type Tab = "model" | "approvals" | "apps" | "mcp" | "phone" | "status" | "appearance";
const tabs: { id: Tab; label: string; icon: LucideIcon }[] = [
  { id: "model", label: "Model", icon: Cpu },
  { id: "approvals", label: "Approvals", icon: ShieldCheck },
  { id: "apps", label: "Apps", icon: Blocks },
  { id: "mcp", label: "MCP servers", icon: Plug },
  { id: "phone", label: "Phone", icon: Smartphone },
  { id: "status", label: "Status", icon: Activity },
  { id: "appearance", label: "Appearance", icon: Palette },
];
const themes: { id: Theme; label: string; icon: LucideIcon }[] = [
  { id: "system", label: "System", icon: Monitor },
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
];

/** Applies at once and is remembered on this computer; it is not part of the host's settings. */
function AppearanceSection() {
  const [theme, setTheme] = useState(readTheme);
  return (
    <fieldset>
      <legend>Theme</legend>
      <p className="settings-note">System follows the light or dark setting of Windows.</p>
      <div className="segmented" role="radiogroup" aria-label="Theme">
        {themes.map(({ id, label, icon: Icon }) => <label key={id}>
          <input type="radio" name="theme" value={id} checked={theme === id} onChange={() => { setTheme(id); applyTheme(id); }} />
          <Icon aria-hidden="true" />{label}
        </label>)}
      </div>
    </fieldset>
  );
}

const classes: Record<ActionClass, string> = { read: "Reading", write: "Writing", external: "Acting outside this computer", commitment: "Making commitments" };
const classNames = Object.keys(classes) as ActionClass[];
const decisions: Decision[] = ["allow", "ask", "deny"];
const efforts: Settings["effort"][] = ["low", "medium", "high", "xhigh", "max"];
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function SettingsDialog({ api, dismiss }: { api: DesktopApi; dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fastModels = useId();
  const [settings, setSettings] = useState<Settings>();
  /** The settings as the host last returned them, before any unsaved edit. */
  const [saved, setSaved] = useState<Settings>();
  const [credential, setCredential] = useState<CredentialState>();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const [custom, setCustom] = useState(false);
  const [models, setModels] = useState<{ list: ModelOption[]; error?: string; loading?: boolean }>({ list: [] });
  // Typing an id by hand instead of picking one, for a model the provider does not list.
  const [typing, setTyping] = useState(false);
  const [codex, setCodex] = useState<CodexStatus>();
  const [codexChecks, recheckCodex] = useState(0);
  const [check, setCheck] = useState<Check & { testing?: boolean }>();
  const [tab, setTab] = useState<Tab>("model");
  const saves = tab === "model" || tab === "approvals";

  useEffect(() => {
    let current = true;
    dialog.current?.showModal();
    void api.settings().then((value) => {
      if (current) { setSettings(value); setSaved(value); }
    }).catch((error: unknown) => {
      if (current) setFeedback({ text: error instanceof Error ? error.message : "Could not load settings.", error: true });
    });
    return () => { current = false; };
  }, [api]);

  // Before settings load (or when the host cannot start) the Anthropic key stays reachable, so a broken key can be replaced.
  const provider = settings?.provider ?? "anthropic";
  const baseUrl = settings?.baseUrl;
  // Without an address, a custom server's key would be looked up, saved and sent for OpenAI's.
  const unaddressed = custom && !webAddress(baseUrl);
  useEffect(() => {
    let current = true;
    setCredential(undefined);
    if (provider === "codex" || unaddressed) return;
    void api.credential(provider, baseUrl).then((value) => {
      if (current) setCredential(value);
    }).catch((error: unknown) => {
      if (current) setFeedback({ text: error instanceof Error ? error.message : "Could not read credential status.", error: true });
    });
    return () => { current = false; };
  }, [api, provider, baseUrl, unaddressed]);

  // The models the provider offers (for Codex, the ones your plan offers), so the model can be picked from a list.
  const keyState = credential?.source;
  useEffect(() => {
    let current = true;
    setModels({ list: [], loading: !unaddressed });
    if (!settings || unaddressed) return;
    const timer = setTimeout(() => {
      void api.models(provider, baseUrl).then((list) => {
        if (current) setModels({ list });
      }).catch((error: unknown) => {
        if (current) setModels({ list: [], error: error instanceof Error ? error.message : "Could not list models." });
      });
    }, 400);
    return () => { current = false; clearTimeout(timer); };
  }, [api, provider, baseUrl, keyState, Boolean(settings), unaddressed]);

  useEffect(() => {
    let current = true;
    setCodex(undefined);
    if (provider !== "codex") return;
    void api.codexStatus().then((value) => { if (current) setCodex(value); }).catch(() => { if (current) setCodex({ found: false, signedIn: null }); });
    return () => { current = false; };
  }, [api, provider, codexChecks]);
  /** Bumped when the tested choice changes, so a late result is ignored. */
  const tests = useRef(0);
  useEffect(() => { tests.current += 1; setCheck(undefined); }, [provider, baseUrl, settings?.model, keyState]);

  async function testConnection() {
    if (!settings) return;
    const tested = ++tests.current;
    setCheck({ ok: false, text: "Testing…", testing: true });
    const outcome = await api.models(settings.provider, settings.baseUrl).then((models) => ({ models }),
      (error: unknown) => ({ error: errorText(error, "Could not reach the provider.") }));
    if (tested === tests.current) setCheck(checkConnection(settings, outcome));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      const { fastModel: input, embeddings: memory, owner: you, ...rest } = settings;
      const owner = you?.name.trim() ? { ...you, name: you.name.trim() } : undefined;
      const fastModel = settings.provider === "codex" ? undefined : input?.trim();
      // An empty embeddings model turns search by meaning off.
      const embeddings = memory?.model.trim() ? { ...memory, model: memory.model.trim() } : undefined;
      const next = await api.saveSettings({ ...rest, ...(fastModel && { fastModel }), ...(embeddings && { embeddings }), ...(owner && { owner }) });
      setSettings(next);
      setSaved(next);
      setFeedback({ text: "Settings saved." });
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "Could not save settings.", error: true });
    } finally {
      setBusy(false);
    }
  }

  /** Watches save at once, from the settings last loaded or saved, so edits left unsaved on other tabs stay out. */
  async function saveWatches(change: NonNullable<Settings["watches"]>) {
    if (!saved) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      const next = await api.saveSettings({ ...saved, watches: { ...saved.watches, ...change } });
      setSaved(next);
      setSettings((current) => current && { ...current, watches: next.watches });
      setFeedback({ text: "Watches saved." });
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "Could not save the watches.", error: true });
    } finally {
      setBusy(false);
    }
  }

  async function submitKey(value: string | null) {
    setBusy(true);
    setFeedback(undefined);
    try {
      if (provider === "codex" || unaddressed) return;
      setCredential(await api.saveKey(provider, value, settings?.baseUrl));
      tests.current += 1;
      setCheck(undefined);
      setKey("");
      if (!settings) {
        const loaded = await api.settings();
        setSettings(loaded);
        setSaved(loaded);
      }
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
      <div className="settings-layout">
      <nav className="settings-nav" aria-label="Settings sections">
        {tabs.map(({ id, label, icon: Icon }) => <button type="button" key={id} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>
          <Icon aria-hidden="true" />{label}
        </button>)}
      </nav>
      <div className="settings-body">
        {tab === "appearance" && <AppearanceSection />}
        {tab === "apps" && <>
          <AppsSection api={api} />
          {settings && <fieldset disabled={busy}>
            <legend>Watch apps</legend>
            <p className="settings-note">OpenDual checks these every five minutes. Connect Gmail and Google Calendar above first.
              A run started by an email asks before anything beyond reading.</p>
            <label className="phone-toggle"><input type="checkbox" checked={Boolean(settings.watches?.email)} disabled={settings.provider === "codex"}
              onChange={(event) => void saveWatches({ email: event.target.checked })} />Start a run when new email arrives in Gmail</label>
            {settings.provider === "codex" && <p className="settings-note">Codex cannot ask before acting, so email starts no runs while it is the provider.</p>}
            <label className="phone-toggle"><input type="checkbox" checked={Boolean(settings.watches?.calendar)}
              onChange={(event) => void saveWatches({ calendar: event.target.checked })} />Prepare for meetings on Google Calendar</label>
            {feedback && <p className={feedback.error ? "inline-error" : "key-state"} role="status">{feedback.text}</p>}
          </fieldset>}
        </>}
        {tab === "mcp" && <McpSection api={api} />}
        {tab === "phone" && <PhoneSection api={api} />}
        {tab === "status" && <StatusSection api={api} />}
        {saves && (settings ? (
          <form id="owner-settings" onSubmit={(event) => void submit(event)}>
            {tab === "model" && <fieldset disabled={busy}>
              <legend>About you</legend>
              <p className="settings-note">OpenDual tells the model your name and time zone with every request.</p>
              <div className="settings-grid">
                <label>Your name<input maxLength={80} value={settings.owner?.name ?? ""}
                  required={Boolean(settings.owner) && settings.owner?.timeZone !== (saved?.owner?.timeZone ?? localZone)}
                  onChange={(event) => setSettings({ ...settings, owner: { timeZone: settings.owner?.timeZone ?? localZone, name: event.target.value } })} /></label>
                <label>Time zone<select value={settings.owner?.timeZone ?? localZone}
                  onChange={(event) => setSettings({ ...settings, owner: { name: settings.owner?.name ?? "", timeZone: event.target.value } })}>
                  {zones(settings.owner?.timeZone ?? localZone).map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
                </select></label>
              </div>
            </fieldset>}
            {tab === "model" && <fieldset disabled={busy}>
              <legend>Model and provider</legend>
              <div className="settings-grid">
                <label>Provider<select value={custom ? "custom" : presetOf(settings).id} onChange={(event) => {
                  const preset = presets.find((item) => item.id === event.target.value)!;
                  const { baseUrl: _, fastModel: _fastModel, ...rest } = settings;
                  setCustom(preset.id === "custom");
                  setKey(""); // a key typed for one server is never saved for another
                  // A model name belongs to one provider, so switching asks for a new one instead of sending the old.
                  const model = preset.provider === "codex" ? "default" : "";
                  if (preset.id === "custom") setSettings({ ...rest, baseUrl: settings.baseUrl, provider: "openai-compatible", model });
                  else setSettings({ ...rest, provider: preset.provider, model, ...(preset.baseUrl ? { baseUrl: preset.baseUrl } : {}) });
                }}>
                  {presets.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
                </select></label>
                {(custom || presetOf(settings).id === "custom") && <label>Server URL
                  <input type="url" required maxLength={2048} placeholder="https://example.com/v1" value={settings.baseUrl ?? ""}
                    onChange={(event) => {
                      setKey("");
                      const { baseUrl: _, ...rest } = settings;
                      setSettings(event.target.value ? { ...rest, baseUrl: event.target.value } : rest);
                    }} />
                </label>}
              </div>
              <div className="settings-grid">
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
                {settings.provider !== "codex" && <label>Fast model
                  <input list={fastModels} maxLength={160} placeholder="Use main model" value={settings.fastModel ?? ""}
                    onChange={(event) => setSettings({ ...settings, fastModel: event.target.value || undefined })} />
                  <datalist id={fastModels}>
                    {models.list.map((model) => <option key={model.id} value={model.id} label={model.name} />)}
                  </datalist>
                </label>}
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
                <p>{!codex ? "Looking for Codex…" : codexNextStep(codex) ?? `Codex is ready: ${codex.signedIn}.`}
                  {codex && codexNextStep(codex) && <> <button type="button" className="quiet-button" onClick={() => recheckCodex((count) => count + 1)}>Check again</button></>}</p>
                <p>Runs use your own Codex and its sign-in; OpenDual never sees it. Codex uses its own tools inside its sandbox, so your
                  approval rules do not apply to a Codex run. Reminders are delivered as plain messages, and follow-up drafts need an API-key provider.</p>
                <p>Real-time turns require an API model provider.</p>
              </div>}
            </fieldset>}
            {tab === "model" && <fieldset disabled={busy}>
              <legend>Memory search</legend>
              <p className="settings-note">With an embeddings model, recall finds facts and past conversations by meaning as well as by keyword.
                Leave the model empty to search by keyword only.</p>
              <div className="settings-grid">
                <label>Embeddings server<input type="url" maxLength={2048} placeholder="http://localhost:11434/v1"
                  required={Boolean(settings.embeddings?.model.trim())} value={settings.embeddings?.baseUrl ?? ""}
                  onChange={(event) => setSettings({ ...settings, embeddings: { model: settings.embeddings?.model ?? "", baseUrl: event.target.value } })} /></label>
                <label>Embeddings model<input maxLength={160} placeholder="Off, e.g. nomic-embed-text or text-embedding-3-small"
                  value={settings.embeddings?.model ?? ""}
                  onChange={(event) => setSettings({ ...settings, embeddings: { baseUrl: settings.embeddings?.baseUrl ?? "", model: event.target.value } })} /></label>
              </div>
              <p className="settings-note">Every saved fact and conversation summary, tool results included, is sent to this server to be indexed,
                and so are your searches, including meeting titles and participants.
                A local server such as Ollama keeps them on this computer and needs no key. Another server uses the API key saved for it.</p>
            </fieldset>}
            {tab === "approvals" && <><fieldset disabled={busy}>
              <legend>When OpenDual may act</legend>
              <p className="settings-note">Allow runs without asking, Ask waits for your approval, Deny never runs.</p>
              {classNames.map((action) => <label key={action} className="policy-row">{classes[action]}
                <select value={settings.policy.classes[action]} onChange={(event) => setSettings({
                  ...settings, policy: { ...settings.policy, classes: { ...settings.policy.classes, [action]: event.target.value as Decision } },
                })}>{decisions.map((value) => <option key={value} value={value}>{words(value)}</option>)}</select>
              </label>)}
            </fieldset>
            <fieldset disabled={busy}>
              <legend>Per tool</legend>
              <p className="settings-note">A choice here wins over the rule for the tool's kind.</p>
              {tools.map((tool) => <label key={tool} className="policy-row">{words(tool)}
                <select value={Object.hasOwn(settings.policy.tools ?? {}, tool) ? settings.policy.tools?.[tool] : ""}
                  onChange={(event) => {
                    const value = event.target.value as Decision | "";
                    const overrides = { ...settings.policy.tools };
                    if (value) Object.defineProperty(overrides, tool, { value, enumerable: true, configurable: true, writable: true });
                    else delete overrides[tool];
                    setSettings({ ...settings, policy: { ...settings.policy, tools: overrides } });
                  }}>
                  <option value="">Follow its kind</option>{decisions.map((value) => <option key={value} value={value}>{words(value)}</option>)}
                </select>
              </label>)}
            </fieldset></>}
          </form>
        ) : !feedback && <p className="key-state">Loading settings…</p>)}
        {tab === "model" && credential && provider !== "codex" && (
          <fieldset disabled={busy}>
            <legend>API key</legend>
            <p className="settings-note">For {settings ? presetOf(settings).name : "Anthropic (Claude)"}</p>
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
        {tab === "model" && settings && settings.provider !== "codex" && <div className="test-row">
          <button type="button" className="button button-line" disabled={check?.testing || !settings.model || unaddressed} onClick={() => void testConnection()}>Test connection</button>
          {check && <p role="status" className={check.ok || check.testing ? "key-state" : "inline-error"}>{check.text}{check.next && <><br />{check.next}</>}</p>}
        </div>}
      </div>
      </div>
      {saves && <footer className="settings-footer">
        {feedback && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "inline-error" : ""}>{feedback.text}</p>}
        <button type="submit" className="button button-green" form="owner-settings" disabled={!settings || busy}>Save changes</button>
      </footer>}
    </dialog>
  );
}
