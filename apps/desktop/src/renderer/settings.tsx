import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Activity, Blocks, Cpu, FlaskConical, FolderOpen, Monitor, Moon, Palette, Plug, Search, Server, Smartphone, Sun, UserRound, Wallet, X, type LucideIcon } from "lucide-react";
import type { ModelOption, Settings } from "@opendual/protocol";
import type { CredentialState, DesktopApi, FolderStatus } from "../shared/bridge.ts";
import { AppsSection } from "./apps.tsx";
import { MemorySection } from "./memory.tsx";
import { Brain } from "lucide-react";
import { words } from "@opendual/conversation";
import { McpSection } from "./mcp.tsx";
import { ChatGptConnection, useChatGpt } from "./chatgpt.tsx";
import { checkConnection, errorText, groupOf, presetOf, presets, webAddress, zones, type Check, type PresetGroup } from "../shared/model-setup.ts";
import { FolderPicker } from "./folder.tsx";
import { PhoneSection } from "./phone.tsx";
import { RemoteSection } from "./remote.tsx";
import { SpendingSection } from "./spending.tsx";
import { StatusSection } from "./status.tsx";
import { EvalsSection } from "./evals.tsx";
import { readQuietHours, type QuietHours } from "./quiet.ts";
import { SkeletonRows } from "./skeleton.tsx";
import { applyTheme, readTheme, type Theme } from "./theme.ts";

export type SettingsTab = "model" | "folder" | "you" | "memory" | "apps" | "mcp" | "phone" | "remote" | "spending" | "status" | "evals" | "appearance";
type Tab = SettingsTab;
interface Section { id: Tab; label: string; icon: LucideIcon; keywords: string }
/** Grouped by what a setting belongs to: this computer, the owner, or this window. */
const groups: { label: string; sections: Section[] }[] = [
  { label: "This computer", sections: [
    { id: "model", label: "Model", icon: Cpu, keywords: "provider api key subscription chatgpt codex anthropic openai embeddings fast effort memory search" },
    { id: "folder", label: "Project folder", icon: FolderOpen, keywords: "files workspace code git directory" },
    { id: "apps", label: "Apps", icon: Blocks, keywords: "gmail calendar composio connect watch email" },
    { id: "mcp", label: "MCP servers", icon: Plug, keywords: "tools server" },
    { id: "phone", label: "Phone", icon: Smartphone, keywords: "android mobile pair companion" },
    { id: "spending", label: "Spending", icon: Wallet, keywords: "cost tokens usage money budget limit export csv" },
    { id: "status", label: "Status", icon: Activity, keywords: "host diagnostics version data folder restart" },
    { id: "evals", label: "Evals", icon: FlaskConical, keywords: "evaluation behaviour test judge score compare runs" },
  ] },
  { label: "You", sections: [
    { id: "you", label: "About you", icon: UserRound, keywords: "name time zone notes rules owner profile shared" },
    { id: "memory", label: "Memory", icon: Brain, keywords: "facts share forget remember" },
  ] },
  { label: "This app", sections: [
    { id: "remote", label: "Server", icon: Server, keywords: "remote vps ssh host another computer connect tailscale" },
    { id: "appearance", label: "Appearance", icon: Palette, keywords: "theme dark light quiet hours notifications" },
  ] },
];
/** The sections whose name or keywords hold every word of the search. Evals shows only where evals have run. */
export function matching(query: string, evals = false): typeof groups {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return groups.map((group) => ({ ...group, sections: group.sections.filter(({ id, label, keywords }) =>
    (evals || id !== "evals") && words.every((word) => `${group.label} ${label} ${keywords}`.toLowerCase().includes(word))) }))
    .filter((group) => group.sections.length);
}
const themes: { id: Theme; label: string; icon: LucideIcon }[] = [
  { id: "system", label: "System", icon: Monitor },
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
];

function FolderSection({ api }: { api: DesktopApi }) {
  const [folder, setFolder] = useState<FolderStatus>();
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let current = true;
    void api.workspace().then((value) => { if (current) setFolder(value); }, (error: unknown) => { if (current) setProblem(errorText(error, "Could not load the folder.")); });
    return () => { current = false; };
  }, [api]);
  return <fieldset>
    <legend>Project folder</legend>
    <p className="settings-note">The one folder OpenDual can work in. Counterparts can read and write files according to their abilities.</p>
    <FolderPicker api={api} folder={folder} changed={setFolder} />
    {problem && <p className="inline-error" role="alert">{problem}</p>}
    <p className="settings-note">After a change, counterparts that worked in the old folder have no file access until you turn it on again in their Abilities tab.
      Nothing in the old folder is moved or deleted.</p>
  </fieldset>;
}

/** Applies at once and is remembered on this computer; it is not part of the host's settings. */
function AppearanceSection() {
  const [theme, setTheme] = useState(readTheme);
  const [hours, setHours] = useState(readQuietHours);
  const [failed, setFailed] = useState(false);
  function change(next: QuietHours) {
    setHours(next);
    try { localStorage.setItem("opendual.quiet", JSON.stringify(next)); setFailed(false); }
    catch { setFailed(true); }
  }
  return (<>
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
    <fieldset>
      <legend>Quiet hours</legend>
      <label className="phone-toggle"><input type="checkbox" checked={hours.enabled}
        onChange={(event) => change({ ...hours, enabled: event.target.checked })} />Hide unread dots for finished work</label>
      <p className="settings-note">Uses this computer’s clock. Routines still run.</p>
      {hours.enabled && <div className="settings-grid">
        {(["start", "end"] as const).map((key) => <label key={key}>{key === "start" ? "From" : "Until"}
          <input type="time" value={hours[key]} onChange={(event) => { if (event.target.value) change({ ...hours, [key]: event.target.value }); }} />
        </label>)}
      </div>}
      {hours.enabled && hours.start === hours.end && <p className="settings-note">Choose different times to mute notifications.</p>}
      {failed && <p role="alert">Could not save quiet hours on this computer.</p>}
    </fieldset>
  </>);
}

const efforts: Settings["effort"][] = ["low", "medium", "high", "xhigh", "max"];
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Sections that are files and processes of this computer: a server has its own, not reachable from here yet. */
function ServerOnly({ tab, server }: { tab: "folder" | "apps" | "mcp" | "phone"; server: string }) {
  const [title, note] = {
    folder: ["Project folder", "Its project folder is chosen on the server, with sudo opendual setup."],
    apps: ["Apps", "Connecting apps to a server is not available yet. Your apps stay with this computer."],
    mcp: ["MCP servers", "MCP servers on a server are not available yet. Yours stay with this computer."],
    phone: ["Phone", "To pair a phone with it, run on the server: sudo opendual phone-access tailscale, then sudo opendual pair. A phone paired with this computer stays connected to this computer."],
  }[tab] as [string, string];
  return <fieldset><legend>{title}</legend><p className="settings-note">You are using {server}. {note}</p></fieldset>;
}

export function SettingsDialog({ api, dismiss, initial = "model" }: { api: DesktopApi; dismiss: () => void; initial?: SettingsTab }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fastModels = useId();
  const keyField = useId();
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
  const [check, setCheck] = useState<Check & { testing?: boolean }>();
  const [tab, setTab] = useState<Tab>(initial);
  const [query, setQuery] = useState("");
  /** The notes shared with every counterpart, once the You section has loaded them, and as last saved. */
  const [notes, setNotes] = useState<{ text: string; saved: string }>();
  const saves = tab === "model" || tab === "you";
  const dirty = Boolean(
    settings && saved && (
      tab === "model"
        ? (settings.provider !== saved.provider
          || (settings.baseUrl ?? "") !== (saved.baseUrl ?? "")
          || settings.model !== saved.model
          || (settings.fastModel ?? "") !== (saved.fastModel ?? "")
          || settings.effort !== saved.effort
          || (settings.embeddings?.baseUrl ?? "") !== (saved.embeddings?.baseUrl ?? "")
          || (settings.embeddings?.model ?? "") !== (saved.embeddings?.model ?? ""))
        : tab === "you"
          ? ((settings.owner?.name ?? "") !== (saved.owner?.name ?? "")
            || (settings.owner?.timeZone ?? "") !== (saved.owner?.timeZone ?? "")
            || Boolean(notes && notes.text !== notes.saved))
          : false
    ),
  );
  /** The server being shown, null for this computer, undefined until known. */
  const [server, setServer] = useState<string | null>();
  useEffect(() => {
    let current = true;
    void api.remote().then(({ active, servers }) => { if (current) setServer(servers.find(({ id }) => id === active)?.name ?? null); },
      () => { if (current) setServer(null); });
    return () => { current = false; };
  }, [api]);
  const ownOnly = tab === "folder" || tab === "apps" || tab === "mcp" || tab === "phone";
  const [evals, setEvals] = useState(false);
  const found = matching(query, evals);

  useEffect(() => {
    let current = true;
    // A developer's screen: without results, or without an answer, it stays hidden.
    void api.evals().then((runs) => { if (current) setEvals(runs.length > 0); }, () => {});
    return () => { current = false; };
  }, [api]);

  useEffect(() => {
    if (tab !== "you" || notes) return;
    let current = true;
    void api.ownerProfile().then((text) => { if (current) setNotes({ text, saved: text }); })
      .catch((error: unknown) => {
        if (!current) return;
        // An unreadable notes file would otherwise lock the editor; saving here replaces it.
        setNotes({ text: "", saved: "" });
        setFeedback({ text: errorText(error, "Could not load your notes."), error: true });
      });
    return () => { current = false; };
  }, [api, tab, notes]);

  useEffect(() => {
    let current = true;
    dialog.current?.showModal();
    void api.settings().then((value) => {
      if (!current) return;
      setSettings(value);
      setSaved(value);
      if (value.provider !== "anthropic") setKey(""); // typed before this, it was for Anthropic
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
    if (provider === "codex" || unaddressed || server !== null) return; // a server's key is set on the server
    void api.credential(provider, baseUrl).then((value) => {
      if (current) setCredential(value);
    }).catch((error: unknown) => {
      if (current) setFeedback({ text: error instanceof Error ? error.message : "Could not read credential status.", error: true });
    });
    return () => { current = false; };
  }, [api, provider, baseUrl, unaddressed, server]);

  // The models the provider offers (for Codex, the ones your plan offers), so the model can be picked from a list.
  const keyState = credential?.source;
  const chatGpt = useChatGpt(api, tab === "model");
  const account = provider === "codex" ? chatGpt.status?.signedIn : undefined;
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
  }, [api, provider, baseUrl, keyState, account, Boolean(settings), unaddressed]);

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
    // The name field's own check is only on the page while About you is open; Save works from every section.
    const you = settings.owner;
    if (you && !you.name.trim() && you.timeZone !== (saved?.owner?.timeZone ?? localZone)) {
      setTab("you");
      setFeedback({ text: "Add your name to save your time zone.", error: true });
      return;
    }
    setBusy(true);
    setFeedback(undefined);
    try {
      // A key pasted but not saved yet belongs to the chosen provider. It goes first, and the settings follow only if that works.
      const withKey = Boolean(key.trim()) && provider !== "codex" && !unaddressed;
      if (withKey) {
        setCredential(await api.saveKey(provider, key.trim(), settings.baseUrl));
        tests.current += 1;
        setCheck(undefined);
        setKey("");
      }
      const { fastModel: input, embeddings: memory, owner: you, ...rest } = settings;
      const owner = you?.name.trim() ? { ...you, name: you.name.trim() } : undefined;
      const fastModel = input?.trim();
      // An empty embeddings model turns search by meaning off.
      const embeddings = memory?.model.trim() ? { ...memory, model: memory.model.trim() } : undefined;
      const next = await api.saveSettings({ ...rest, ...(fastModel && { fastModel }), ...(embeddings && { embeddings }), ...(owner && { owner }) });
      setSettings(next);
      setSaved(next);
      // Notes written before the app could edit them reach every counterpart only once saved here, from this section.
      if (notes && (notes.text !== notes.saved || (tab === "you" && !next.ownerNotesShared && notes.text.trim()))) {
        const text = await api.saveOwnerProfile(notes.text);
        setNotes({ text, saved: text });
        const shared = { ...next, ownerNotesShared: true };
        setSettings(shared);
        setSaved(shared);
      }
      setFeedback({ text: withKey ? "Settings and API key saved. The local host restarted." : "Settings saved." });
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

  const local = settings && groupOf(presetOf(settings)) === "local";
  /** The chosen provider's key, next to the provider. A local server seldom needs one. */
  const keyBox = credential && provider !== "codex" && <div className="key-box">
    <label htmlFor={keyField}>API key for {settings ? presetOf(settings).name : "Anthropic (Claude)"}{local && ", only if it asks for one"}</label>
    <div className="key-row">
      <input id={keyField} type="password" autoComplete="off" value={key}
        placeholder={credential.source === "stored" ? "Saved. Paste a new one to replace it" : credential.source === "environment" ? "Using a key from the environment" : "Paste your key"}
        maxLength={4096} disabled={!credential.available || busy || unaddressed} onChange={(event) => setKey(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault(); // saves the key, not the settings around it
          if (key.trim()) void submitKey(key);
        }} />
      <button type="button" className="button button-line" disabled={!key.trim() || !credential.available || busy} onClick={() => void submitKey(key)}>Save key</button>
    </div>
    <p className="settings-note">{credential.source === "stored" ? `Encrypted on this device${credential.origin ? `, sent only to ${credential.origin}` : ""}. ` : ""}
      {settings && presetOf(settings).keys && credential.source === "missing" && <>Create one at <button type="button" className="link-button"
        onClick={() => void api.openLink(presetOf(settings).keys!).catch(() => {})}>{new URL(presetOf(settings).keys!).hostname}</button>. </>}
      Saving or removing a key restarts the local host and stops active runs.</p>
    {credential.source === "stored" && <button type="button" className="quiet-button" disabled={busy} onClick={() => void submitKey(null)}>Remove saved key</button>}
    {!credential.available && <p className="inline-error">Secure storage is unavailable on this device.</p>}
  </div>;

  return (
    <dialog ref={dialog} className="settings" aria-labelledby="settings-title" onCancel={dismiss}>
      <header className="settings-heading"><h2 id="settings-title">Settings</h2><button type="button" className="icon-button" aria-label="Close settings" onClick={dismiss}><X aria-hidden="true" /></button></header>
      <div className="settings-layout">
      <nav className="settings-nav" aria-label="Settings sections">
        <label className="settings-search"><Search aria-hidden="true" />
          <input type="search" aria-label="Search settings" placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { const first = found[0]?.sections[0]; if (event.key === "Enter" && first) setTab(first.id); }} /></label>
        {found.map((group) => <div key={group.label} className="settings-group" role="group" aria-label={group.label}>
          <h3>{server && group.label === "This computer" ? server : group.label}</h3>
          {group.sections.map(({ id, label, icon: Icon }) => <button type="button" key={id} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>
            <Icon aria-hidden="true" />{label}
          </button>)}
        </div>)}
        {!found.length && <p className="settings-note">No setting matches.</p>}
      </nav>
      <div className="settings-body">
        {ownOnly && server && <ServerOnly tab={tab} server={server} />}
        {tab === "appearance" && <AppearanceSection />}
        {tab === "folder" && server === null && <FolderSection api={api} />}
        {tab === "memory" && <MemorySection api={api} />}
        {tab === "apps" && server === null && <>
          <AppsSection api={api} />
          {settings && <fieldset disabled={busy}>
            <legend>Watch apps</legend>
            <p className="settings-note">OpenDual checks these every five minutes. Connect Gmail and Google Calendar above first.
              Runs can use enabled tools automatically.</p>
            <label className="phone-toggle"><input type="checkbox" checked={Boolean(settings.watches?.email)}
              onChange={(event) => void saveWatches({ email: event.target.checked })} />Start a run when new email arrives in Gmail</label>
            <label className="phone-toggle"><input type="checkbox" checked={Boolean(settings.watches?.calendar)}
              onChange={(event) => void saveWatches({ calendar: event.target.checked })} />Prepare for meetings on Google Calendar</label>
            {feedback && <p className={feedback.error ? "inline-error" : "key-state"} role="status">{feedback.text}</p>}
          </fieldset>}
        </>}
        {tab === "mcp" && server === null && <McpSection api={api} />}
        {tab === "remote" && <RemoteSection api={api} />}
        {tab === "phone" && server === null && <PhoneSection api={api} />}
        {tab === "spending" && <SpendingSection api={api} />}
        {tab === "status" && <StatusSection api={api} />}
        {tab === "evals" && <EvalsSection api={api} />}
        {saves && (settings ? (
          <form id="owner-settings" onSubmit={(event) => void submit(event)}>
            {tab === "you" && <fieldset disabled={busy}>
              <legend>About you</legend>
              <p className="settings-note">Every counterpart is told your name and time zone with each request.</p>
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
            {tab === "you" && <fieldset disabled={busy || !notes}>
              <legend>Shared with every counterpart</legend>
              <p className="settings-note">How you like to work, people they should know, and rules every counterpart follows.
                Each counterpart reads this with every request. Keep private details out.</p>
              {!saved?.ownerNotesShared && notes?.saved.trim() && <p className="settings-note">Right now only your default Dual reads these notes.
                Save changes here to share them with every counterpart.</p>}
              <textarea className="owner-notes" aria-label="Notes shared with every counterpart" rows={10} maxLength={32 * 1024}
                placeholder={"I prefer short updates in the morning.\nNever email a customer without asking me first."}
                value={notes?.text ?? ""} onChange={(event) => setNotes((current) => current && { ...current, text: event.target.value })} />
            </fieldset>}
            {tab === "model" && <fieldset disabled={busy}>
              <legend>Model and provider</legend>
              <div className="model-setup-compact">
                <div className="settings-grid">
                  <label>Provider
                    <select aria-label="Provider" value={custom ? "custom" : presetOf(settings).id} onChange={(event) => {
                      const id = event.target.value;
                      if (id === "codex" && !busy) chatGpt.choose();
                      const preset = presets.find((item) => item.id === id)!;
                      const { baseUrl: _, fastModel: _fastModel, ...rest } = settings;
                      setCustom(preset.id === "custom");
                      setKey(""); // a key typed for one server is never saved for another
                      // A model name belongs to one provider, so switching asks for a new one instead of sending the old.
                      const model = preset.provider === "codex" ? "default" : "";
                      if (preset.id === "custom") setSettings({ ...rest, baseUrl: settings.baseUrl, provider: "openai-compatible", model });
                      else setSettings({ ...rest, provider: preset.provider, model, ...(preset.baseUrl ? { baseUrl: preset.baseUrl } : {}) });
                    }}>
                      {([
                        { id: "subscription", label: "Subscriptions" },
                        { id: "key", label: "API keys" },
                        { id: "local", label: "On this computer" },
                      ] as { id: PresetGroup; label: string }[]).map((group) => (
                        <optgroup key={group.id} label={group.label}>
                          {presets.filter((preset) => groupOf(preset) === group.id).map((preset) => (
                            <option key={preset.id} value={preset.id}>
                              {preset.name.replace(" (on this computer)", "").replace("Other OpenAI-compatible server", "Another server")}
                            </option>
                          ))}
                          {group.id === "subscription" && <option disabled>Claude subscription (not allowed by Anthropic)</option>}
                        </optgroup>
                      ))}
                    </select>
                  </label>
                  {(custom || presetOf(settings).id === "custom") && <label>Server URL
                    <input type="url" required maxLength={2048} placeholder="https://example.com/v1" value={settings.baseUrl ?? ""}
                      onChange={(event) => {
                        setKey("");
                        const { baseUrl: _, ...rest } = settings;
                        setSettings(event.target.value ? { ...rest, baseUrl: event.target.value } : rest);
                      }} />
                  </label>}
                </div>
                <div className="model-details">
              {keyBox}
              {settings.provider === "codex" && <>
                <ChatGptConnection api={api} chatGpt={chatGpt} />
                <p className="settings-note">Your plan is used only for the AI model. Apps you connected in ChatGPT are not used here: connect them in Apps.</p>
              </>}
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
                      {codexDefault && <option value="default">Automatic{standard ? ` (${standard.name ?? standard.id})` : ""}</option>}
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
                <label>Fast model
                  <input list={fastModels} maxLength={160} placeholder="Use main model" value={settings.fastModel ?? ""}
                    onChange={(event) => setSettings({ ...settings, fastModel: event.target.value || undefined })} />
                  <datalist id={fastModels}>
                    {models.list.map((model) => <option key={model.id} value={model.id} label={model.name} />)}
                  </datalist>
                </label>
                {settings.provider !== "openai-compatible" && <label>Effort<select value={settings.effort} onChange={(event) => setSettings({ ...settings, effort: event.target.value as Settings["effort"] })}>
                  {efforts.map((effort) => <option key={effort} value={effort}>{effort === "xhigh" ? "Extra high" : words(effort)}</option>)}
                </select></label>}
              </div>
              {presetOf(settings).hint && <p className="settings-note">{presetOf(settings).hint}</p>}
              {models.error && <p className="settings-note">Could not load the model list: {models.error}</p>}
              {settings.provider !== "codex" && <div className="test-row">
                <button type="button" className="button button-line" disabled={check?.testing || !settings.model || unaddressed} onClick={() => void testConnection()}>Test connection</button>
                {check && <p role="status" className={check.ok || check.testing ? "key-state" : "inline-error"}>{check.text}{check.next && <><br />{check.next}</>}</p>}
              </div>}
              </div>
              </div>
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
          </form>
        ) : !feedback && <SkeletonRows rows={4} label="Loading settings" />)}
        {/* Without settings there is no form, but a key can still be fixed. */}
        {tab === "model" && !settings && keyBox}
      </div>
      </div>
      {saves && (dirty || feedback) && <footer className="settings-footer">
        {feedback && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "inline-error" : ""}>{feedback.text}</p>}
        {dirty && <button type="submit" className="button button-primary" form="owner-settings" disabled={!settings || busy}>Save changes</button>}
      </footer>}
    </dialog>
  );
}

