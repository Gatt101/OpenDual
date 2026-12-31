import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Activity, Blocks, Cpu, FlaskConical, FolderOpen, Gauge, Laptop, LayoutPanelLeft, LogOut, Monitor, Moon, Palette, Plug, RefreshCw, Search, Server, Smartphone, Sun, UserRound, X, type LucideIcon } from "lucide-react";
import type { ModelOption, Settings } from "@opendual/protocol";
import type { CredentialState, DesktopApi, FolderStatus } from "../shared/bridge.ts";
import { AppsSection } from "./apps.tsx";
import { MemorySection } from "./memory.tsx";
import { Brain } from "lucide-react";
import { words } from "@opendual/conversation";
import { McpSection } from "./mcp.tsx";
import { ChatGptConnection, useChatGpt } from "./chatgpt.tsx";
import { checkConnection, errorText, groupOf, nameInText, presetOf, presets, webAddress, type Check } from "../shared/model-setup.ts";
import { FolderPicker } from "./folder.tsx";
import { DevicesSection } from "./devices.tsx";
import { PhoneSection } from "./phone.tsx";
import { ProviderPicker } from "./provider-picker.tsx";
import { RemoteSection } from "./remote.tsx";
import { SpendingSection } from "./spending.tsx";
import { UsageSection } from "./usage.tsx";
import { StatusSection } from "./status.tsx";
import { UpdateSection } from "./update.tsx";
import { EvalsSection } from "./evals.tsx";
import { readQuietHours, type QuietHours } from "./quiet.ts";
import { SkeletonRows } from "./skeleton.tsx";
import { TimeZoneField } from "./time-zone.tsx";
import { applyTheme, readTheme, type Theme } from "./theme.ts";
import { shows, ViewChoice, type View } from "./view.tsx";

export type SettingsTab = "view" | "model" | "folder" | "you" | "memory" | "apps" | "mcp" | "phone" | "devices" | "remote" | "spending" | "status" | "update" | "evals" | "appearance" | "sign-out";
type Tab = SettingsTab;
interface Section { id: Tab; label: string; icon: LucideIcon; keywords: string; /** The first view that lists it. */ from?: View }
/** Grouped by what a setting belongs to: this computer, the owner, or this window. */
const groups: { label: string; sections: Section[] }[] = [
  { label: "This computer", sections: [
    { id: "model", label: "Model", icon: Cpu, keywords: "provider api key subscription chatgpt codex anthropic openai embeddings fast effort memory search" },
    { id: "folder", label: "Project folder", icon: FolderOpen, keywords: "files workspace code git directory", from: "standard" },
    { id: "apps", label: "Apps", icon: Blocks, keywords: "gmail calendar composio connect watch email" },
    { id: "mcp", label: "MCP servers", icon: Plug, keywords: "tools server", from: "advanced" },
    { id: "phone", label: "Phone", icon: Smartphone, keywords: "android mobile pair companion" },
    { id: "spending", label: "Usage", icon: Gauge, keywords: "spending cost tokens credits balance plan chatgpt money budget limit left export csv", from: "standard" },
    { id: "status", label: "Status", icon: Activity, keywords: "host diagnostics version data folder restart", from: "advanced" },
    { id: "update", label: "Updates", icon: RefreshCw, keywords: "update upgrade newer version release download install" },
    { id: "evals", label: "Evals", icon: FlaskConical, keywords: "evaluation behaviour test judge score compare runs", from: "advanced" },
  ] },
  { label: "You", sections: [
    { id: "you", label: "About you", icon: UserRound, keywords: "name time zone notes rules owner profile shared" },
    { id: "memory", label: "Memory", icon: Brain, keywords: "facts share forget remember", from: "standard" },
  ] },
  { label: "This app", sections: [
    { id: "view", label: "View", icon: LayoutPanelLeft, keywords: "easy simple standard advanced hide show layout more less bots" },
    { id: "devices", label: "Other devices", icon: Laptop, keywords: "another computer laptop browser chrome web connect sign in code tailscale", from: "advanced" },
    { id: "remote", label: "Server", icon: Server, keywords: "remote vps ssh host another computer connect tailscale", from: "advanced" },
    { id: "appearance", label: "Appearance", icon: Palette, keywords: "theme dark light quiet hours notifications" },
    { id: "sign-out", label: "Sign out", icon: LogOut, keywords: "log out browser session leave" },
  ] },
];
/**
 * The sections whose name or keywords hold every word of the search. Evals shows only where evals have run. A browser
 * signs in and out of the one server it shows; the app chooses between servers instead. A simpler view lists fewer
 * sections, but a search still finds them all, and the one that is `open` stays.
 */
export function matching(query: string, evals = false, browser = false, view: View = "advanced", open?: Tab): typeof groups {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return groups.map((group) => ({ ...group, label: browser && group.label === "This app" ? "This browser" : group.label })).map((group) => ({ ...group, sections: group.sections.filter(({ id, label, keywords, from = "easy" }) => (words.length > 0 || id === open || shows(view, from)) &&
    (evals || id !== "evals") && !(browser ? ["remote", "devices"] : ["sign-out"]).includes(id) && words.every((word) => `${group.label} ${label} ${keywords}`.toLowerCase().includes(word))) }))
    .filter((group) => group.sections.length);
}
const themes: { id: Theme; label: string; icon: LucideIcon }[] = [
  { id: "system", label: "System", icon: Monitor },
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
];

function SignOutSection({ api }: { api: DesktopApi }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  async function leave(everywhere: boolean) {
    setBusy(true);
    setProblem("");
    try {
      await api.signOut?.(everywhere); // the sign-in page takes over from here
    } catch (error) {
      setProblem(errorText(error, "Could not sign out."));
      setBusy(false);
    }
  }
  return <fieldset disabled={busy}>
    <legend>Sign out</legend>
    <p className="settings-note">Your bots keep working. To sign in again you need a new code from {api.onDesktop ? "your computer, under Settings → Other devices" : "the server"}.</p>
    <div className="status-actions">
      <button type="button" className="button button-line" onClick={() => void leave(false)}>Sign out</button>
      <button type="button" className="quiet-button" onClick={() => void leave(true)}>Sign out every browser</button>
    </div>
    {problem && <p className="inline-error" role="alert">{problem}</p>}
    <p className="settings-note">A browser you don't use for 30 days is signed out by itself. Phones and the desktop app are not affected.</p>
  </fieldset>;
}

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
    <p className="settings-note">The one folder OpenDual can work in</p>
    <FolderPicker api={api} folder={folder} changed={setFolder} />
    {problem && <p className="inline-error" role="alert">{problem}</p>}
    <p className="settings-note">Changing it turns off file access for bots that used the old folder. Turn it on again under Abilities.
      Nothing in the old folder is moved or deleted.</p>
  </fieldset>;
}

/** Applies at once and is remembered on this computer; it is not part of the host's settings. */
function AppearanceSection({ api }: { api: DesktopApi }) {
  const [theme, setTheme] = useState(readTheme);
  const [hours, setHours] = useState(readQuietHours);
  const [failed, setFailed] = useState(false);
  function change(next: QuietHours) {
    setHours(next);
    try { localStorage.setItem("opendual.quiet", JSON.stringify(next)); setFailed(false); }
    catch { setFailed(true); }
  }
  const [allowed, setAllowed] = useState(() => api.browserNotifications?.state());
  const [starts, setStarts] = useState<boolean | null>(null);
  useEffect(() => { void api.startsAtLogin?.().then(setStarts).catch(() => {}); }, [api]);
  return (<>
    <fieldset>
      <legend>Theme</legend>
      <div className="segmented" role="radiogroup" aria-label="Theme">
        {themes.map(({ id, label, icon: Icon }) => <label key={id}>
          <input type="radio" name="theme" value={id} checked={theme === id} onChange={() => { setTheme(id); applyTheme(id); }} />
          <Icon aria-hidden="true" />{label}
        </label>)}
      </div>
    </fieldset>
    {allowed && <fieldset>
      <legend>Notifications</legend>
      {allowed === "on" ? <p className="settings-note">This browser shows them while OpenDual is open in a tab.</p>
        : allowed === "blocked" ? <p className="settings-note">Your browser blocks them. Allow notifications for this address in its site settings.</p>
          : <><p className="settings-note">Hear from your bots while you are in another tab or app.</p>
            <button type="button" className="button button-line" onClick={() => void api.browserNotifications!.ask().then(() => setAllowed(api.browserNotifications!.state())).catch(() => {})}>Allow notifications</button></>}
    </fieldset>}
    {starts !== null && <fieldset>
      <legend>In the background</legend>
      <label className="switch-row">Start OpenDual when you sign in to this computer<input type="checkbox" role="switch" className="switch" checked={starts}
        onChange={(event) => void api.setStartsAtLogin!(event.target.checked).then(setStarts).catch(() => {})} /></label>
      <p className="settings-note">While a bot is proactive or an automation is on, closing the window keeps OpenDual running. To stop it, choose Quit from its icon by the clock, or in the Dock on a Mac.</p>
    </fieldset>}
    <fieldset>
      <legend>Quiet hours</legend>
      <label className="switch-row">Mute notifications and hide unread dots<input type="checkbox" role="switch" className="switch" checked={hours.enabled}
        onChange={(event) => change({ ...hours, enabled: event.target.checked })} /></label>
      <p className="settings-note">Uses this computer’s clock. Automations still run, and what you missed is in the Inbox.</p>
      {hours.enabled && <div className="settings-grid">
        {(["start", "end"] as const).map((key) => <label key={key}>{key === "start" ? "From" : "Until"}
          <input type="time" value={hours[key]} onChange={(event) => { if (event.target.value) change({ ...hours, [key]: event.target.value }); }} />
        </label>)}
      </div>}
      {hours.enabled && hours.start === hours.end && <p className="settings-note">Choose two different times.</p>}
      {failed && <p role="alert" className="inline-error">Could not save quiet hours on this computer.</p>}
    </fieldset>
  </>);
}

/** What Save sends. About you saves only the owner, so a provider that was just being looked at does not become the default. */
export const toSave = (tab: SettingsTab, settings: Settings, saved: Settings | undefined): Settings =>
  tab === "you" && saved ? { ...saved, owner: settings.owner } : settings;

const efforts: Settings["effort"][] = ["low", "medium", "high", "xhigh", "max"];
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function SettingsDialog({ view, chooseView, bots, api, dismiss, initial = "model" }: { view: View; chooseView: (view: View) => void; /** How many bots there are beside the Dual. */ bots: number; api: DesktopApi; dismiss: () => void; initial?: SettingsTab }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fastModels = useId();
  const keyField = useId();
  const effortField = useId();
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
  /** The name of the server being shown. None for this computer. */
  const [server, setServer] = useState<string>();
  useEffect(() => {
    let current = true;
    void api.remote().then(({ active, servers }) => { if (current) setServer(servers.find(({ id }) => id === active)?.name); }, () => {});
    return () => { current = false; };
  }, [api]);
  const [evals, setEvals] = useState(false);
  const found = matching(query, evals, Boolean(api.signOut), view, tab);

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

  /** The providers that are set up. A server too old to say has only its default. */
  const [services, setServices] = useState<string[]>([]);
  useEffect(() => {
    if (tab !== "model" || !saved) return;
    let current = true;
    void api.modelServices().then((items) => { if (current) setServices(items?.map(({ id }) => id) ?? []); }).catch(() => {}); // the last list stays
    return () => { current = false; };
  }, [api, tab, saved, keyState, account]);

  function pickProvider(id: string) {
    if (!settings || !saved) return;
    const preset = presets.find((item) => item.id === id)!;
    setCustom(id === "custom");
    setTyping(false);
    setKey(""); // a key typed for one server is never saved for another
    const { baseUrl: _, fastModel: _fastModel, ...rest } = settings;
    // Back at the default: its own model again, so a look around changes nothing.
    if (id === presetOf(saved).id) {
      setSettings({ ...rest, provider: saved.provider, model: saved.model, ...(saved.baseUrl && { baseUrl: saved.baseUrl }), ...(saved.fastModel && { fastModel: saved.fastModel }) });
      return;
    }
    // A model name belongs to one provider, so switching asks for a new one instead of sending the old.
    const model = preset.provider === "codex" ? "default" : "";
    setSettings({ ...rest, provider: preset.provider, model, ...(preset.baseUrl && { baseUrl: preset.baseUrl }) });
  }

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
    const keep = (next: Settings) => {
      setSaved(next);
      setSettings((current) => tab === "you" && current ? { ...current, owner: next.owner, ownerNotesShared: next.ownerNotesShared } : next);
    };
    try {
      // A key pasted but not saved yet belongs to the chosen provider. It goes first, and the settings follow only if that works.
      const withKey = tab === "model" && Boolean(key.trim()) && provider !== "codex" && !unaddressed;
      if (withKey) {
        setCredential(await api.saveKey(provider, key.trim(), settings.baseUrl));
        tests.current += 1;
        setCheck(undefined);
        setKey("");
      }
      const { fastModel: input, embeddings: memory, owner: you, ...rest } = toSave(tab, settings, saved);
      const owner = you?.name.trim() ? { ...you, name: you.name.trim() } : undefined;
      const fastModel = input?.trim();
      // An empty embeddings model turns search by meaning off.
      const embeddings = memory?.model.trim() ? { ...memory, model: memory.model.trim() } : undefined;
      const next = await api.saveSettings({ ...rest, ...(fastModel && { fastModel }), ...(embeddings && { embeddings }), ...(owner && { owner }) });
      keep(next);
      // Notes written before the app could edit them reach every counterpart only once saved here, from this section.
      if (notes && (notes.text !== notes.saved || (tab === "you" && !next.ownerNotesShared && notes.text.trim()))) {
        const text = await api.saveOwnerProfile(notes.text);
        setNotes({ text, saved: text });
        keep({ ...next, ownerNotesShared: true });
      }
      setFeedback({ text: withKey ? "Settings and API key saved. OpenDual restarted." : "Settings saved." });
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "Could not save settings.", error: true });
    } finally {
      setBusy(false);
    }
  }

  /** A server from before bots were proactive, which still has one switch for new email. */
  const [older, setOlder] = useState(false);
  useEffect(() => { void api.proactive().then((state) => setOlder(state === null)).catch(() => {}); }, [api]);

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
  const isDefault = !settings || !saved || (presetOf(settings).id === presetOf(saved).id && (settings.baseUrl ?? "") === (saved.baseUrl ?? ""));
  const makeDefault = "To make it the default, choose a model and save changes.";
  const adding = custom || local ? makeDefault : services.includes(presetOf(settings ?? { provider }).id) ? `You can pick it in any chat. ${makeDefault}`
    : `${provider === "codex" ? "Once connected, you can pick it in any chat." : "Once its key is saved, you can pick it in any chat."} ${makeDefault}`;
  /** The chosen provider's key, next to the provider. A local server seldom needs one. */
  const keyBox = credential && provider !== "codex" && <div className="key-box">
    <label htmlFor={keyField}>API key for {settings ? nameInText(presetOf(settings)) : "Anthropic (Claude)"}{local && ", only if it asks for one"}</label>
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
    <p className="settings-note">{credential.source === "stored" ? `${server ? `Saved on ${server}, where only OpenDual can read it` : "Encrypted on this device"}${credential.origin ? `, sent only to ${credential.origin}` : ""}. ` : ""}
      {settings && presetOf(settings).keys && credential.source === "missing" && <>Create one at <button type="button" className="link-button"
        onClick={() => void api.openLink(presetOf(settings).keys!).catch(() => {})}>{new URL(presetOf(settings).keys!).hostname}</button>. </>}
      Saving or removing a key restarts OpenDual and stops active runs.</p>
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
        {found.map((group) => ({ ...group, name: group.label !== "This computer" || !server ? group.label : api.signOut ? api.onDesktop ? "Your computer" : "Your server" : server })).map((group) => <div key={group.label} className="settings-group" role="group" aria-label={group.name}>
          <h3>{group.name}</h3>
          {group.sections.map(({ id, label, icon: Icon }) => <button type="button" key={id} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>
            <Icon aria-hidden="true" />{id === "model" && view === "easy" ? "AI service" : label}
          </button>)}
        </div>)}
        {!found.length && <p className="settings-note">No setting matches.</p>}
      </nav>
      <div className="settings-body">
        {tab === "view" && <fieldset>
          <legend>View</legend>
          <p className="settings-note">How much OpenDual shows on this device. Your bots can do the same in each.</p>
          <ViewChoice view={view} choose={chooseView} />
          {view !== "advanced" && <p className="settings-note">{bots > 0 && `${bots === 1 ? "1 bot is" : `${bots} bots are`} hidden. `}What is hidden keeps working, automations too. If a bot needs you, it still asks.</p>}
        </fieldset>}
        {tab === "appearance" && <AppearanceSection api={api} />}
        {tab === "folder" && <FolderSection api={api} />}
        {tab === "memory" && <MemorySection api={api} />}
        {tab === "apps" && <>
          <AppsSection api={api} server={server} />
          {settings && <fieldset disabled={busy}>
            <legend>Watch apps</legend>
            {older ? <label className="switch-row">Start work when new email arrives in Gmail<input type="checkbox" role="switch" className="switch" checked={Boolean(settings.watches?.email)}
              onChange={(event) => void saveWatches({ email: event.target.checked })} /></label>
              : <p className="settings-note">To hear about email that needs you, open a bot’s Abilities and choose Tell me or Prepare under Proactive.</p>}
            <label className="switch-row">Prepare for meetings on Google Calendar<input type="checkbox" role="switch" className="switch" checked={Boolean(settings.watches?.calendar)}
              onChange={(event) => void saveWatches({ calendar: event.target.checked })} /></label>
            {feedback && <p className={feedback.error ? "inline-error" : "key-state"} role="status">{feedback.text}</p>}
          </fieldset>}
        </>}
        {tab === "mcp" && <McpSection api={api} server={server} />}
        {tab === "remote" && <RemoteSection api={api} />}
        {tab === "sign-out" && <SignOutSection api={api} />}
        {tab === "devices" && <DevicesSection api={api} />}
        {tab === "phone" && <PhoneSection api={api} server={server} />}
        {tab === "spending" && <><UsageSection api={api} /><SpendingSection api={api} /></>}
        {tab === "update" && <UpdateSection api={api} server={server} />}
        {tab === "status" && <StatusSection api={api} server={server} />}
        {tab === "evals" && <EvalsSection api={api} />}
        {saves && (settings ? (
          <form id="owner-settings" onSubmit={(event) => void submit(event)}>
            {tab === "you" && <fieldset disabled={busy}>
              <legend>About you</legend>
              <p className="settings-note">Every bot is told your name and time zone.</p>
              <div className="settings-grid">
                <label>Your name<input maxLength={80} value={settings.owner?.name ?? ""}
                  required={Boolean(settings.owner) && settings.owner?.timeZone !== (saved?.owner?.timeZone ?? localZone)}
                  onChange={(event) => setSettings({ ...settings, owner: { timeZone: settings.owner?.timeZone ?? localZone, name: event.target.value } })} /></label>
                <TimeZoneField value={settings.owner?.timeZone ?? localZone} disabled={busy}
                  change={(timeZone) => setSettings({ ...settings, owner: { name: settings.owner?.name ?? "", timeZone } })} />
              </div>
            </fieldset>}
            {tab === "you" && <fieldset disabled={busy || !notes}>
              <legend>Notes for every bot</legend>
              <p className="settings-note">How you like to work, people they should know, and rules to follow. Every bot reads this, so keep private details out.</p>
              {!saved?.ownerNotesShared && notes?.saved.trim() && <p className="settings-note">Right now only your Dual reads these notes.
                Save changes here to share them with every bot.</p>}
              <textarea className="owner-notes" aria-label="Notes for every bot" maxLength={32 * 1024}
                placeholder={"I prefer short updates in the morning.\nNever email a customer without asking me first."}
                value={notes?.text ?? ""} onChange={(event) => setNotes((current) => current && { ...current, text: event.target.value })} />
            </fieldset>}
            {tab === "model" && <fieldset disabled={busy}>
              <legend>Model and provider</legend>
              <p className="settings-note">Pick one to change it. Bots use the default unless you choose another for a bot or a chat.</p>
              <ProviderPicker value={custom ? "custom" : presetOf(settings).id} pick={pickProvider} press={(id) => { if (id === "codex" && !busy) chatGpt.choose(); }}
                mine={[...new Set([presetOf(saved ?? settings).id, ...services])]} computer={server}>
              {(custom || presetOf(settings).id === "custom") && <div className="settings-grid"><label>Server URL
                <input type="url" required maxLength={2048} placeholder="https://example.com/v1" value={settings.baseUrl ?? ""}
                  onChange={(event) => {
                    setCustom(true); // an address that is empty, or a known provider's, is still being typed here
                    setKey("");
                    const { baseUrl: _, ...rest } = settings;
                    setSettings(event.target.value ? { ...rest, baseUrl: event.target.value } : rest);
                  }} />
              </label></div>}
              {keyBox}
              {settings.provider === "codex" && <>
                <ChatGptConnection api={api} chatGpt={chatGpt} server={server} />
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
                        {!model.name ? model.id : models.list.some((other) => other !== model && other.name === model.name) ? `${model.name} · ${model.id}` : model.name}{model.isDefault && !codexDefault ? " (default)" : ""}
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
              </div>
              {settings.provider !== "openai-compatible" && <div className="effort"><span id={effortField}>Effort</span>
                <div className="segmented" role="radiogroup" aria-labelledby={effortField}>
                  {efforts.map((effort) => <label key={effort}><input type="radio" name="effort" checked={settings.effort === effort} onChange={() => setSettings({ ...settings, effort })} />
                    {effort === "xhigh" ? "Extra high" : words(effort)}</label>)}
                </div>
                <p className="settings-note">Higher thinks longer and uses more of your limit.</p></div>}
              {presetOf(settings).hint && !(settings.provider === "anthropic" && credential && credential.source !== "missing") && <p className="settings-note">{presetOf(settings).hint}</p>}
              {models.error && <p className="settings-note">Could not load the model list: {models.error}</p>}
              {settings.provider !== "codex" && <div className="test-row">
                <button type="button" className="button button-line" disabled={check?.testing || !settings.model || unaddressed} onClick={() => void testConnection()}>Test connection</button>
                {check && <p role="status" className={check.ok || check.testing ? "key-state" : "inline-error"}>{check.text}{check.next && <><br />{check.next}</>}</p>}
              </div>}
              {!isDefault && <p className="settings-note">{adding}</p>}
              </ProviderPicker>
            </fieldset>}
            {tab === "model" && <fieldset disabled={busy}>
              {/* A field the form refuses must be in view, or Save would seem to do nothing. */}
              <details className="apps-advanced" onInvalidCapture={(event) => { event.currentTarget.open = true; }}>
              <summary>Memory search<small>{settings.embeddings?.model.trim() ? "By meaning" : "By keyword"}</small></summary>
              <p className="settings-note">Add an embeddings model to find facts and past chats by meaning, not only by keyword. Leave it empty to turn this off.</p>
              <div className="settings-grid">
                <label>Embeddings server<input type="url" maxLength={2048} placeholder="http://localhost:11434/v1"
                  required={Boolean(settings.embeddings?.model.trim())} value={settings.embeddings?.baseUrl ?? ""}
                  onChange={(event) => setSettings({ ...settings, embeddings: { model: settings.embeddings?.model ?? "", baseUrl: event.target.value } })} /></label>
                <label>Embeddings model<input maxLength={160} placeholder="nomic-embed-text"
                  value={settings.embeddings?.model ?? ""}
                  onChange={(event) => setSettings({ ...settings, embeddings: { baseUrl: settings.embeddings?.baseUrl ?? "", model: event.target.value } })} /></label>
              </div>
              <p className="settings-note">Every saved fact and conversation summary, tool results included, is sent to this server to be indexed,
                and so are your searches, including meeting titles and participants.
                A local server such as Ollama, on the same computer as OpenDual, keeps them there and needs no key. Another server uses the API key saved for it.</p>
              </details>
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

