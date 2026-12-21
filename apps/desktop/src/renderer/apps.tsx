import { useEffect, useRef, useState, type FormEvent } from "react";
import { SkeletonRows } from "./skeleton.tsx";
import {
  Blocks, CalendarDays, FileText, GitPullRequest, HardDrive, ListChecks, Mail, MessageSquare, NotebookPen, Search, Sheet, SquareKanban, Users,
  type LucideIcon,
} from "lucide-react";
import { Logo } from "./logo.tsx";
import type { AppConnection, AppsState, AppToolClass, AppToolSetting, DesktopApi } from "../shared/bridge.ts";

const message = (error: unknown, fallback: string) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")
  : fallback;
// ponytail: connections come back as slugs only, so "googlecalendar" reads as "Google Calendar" by rule, not by lookup.
export const appName = (slug: string) => slug === "clickup" ? "ClickUp" : slug.replace(/^google(?=[a-z])/, "google ").replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
const pending = (status: string) => status === "INITIATED" || status === "INITIALIZING";

interface App { slug: string; name: string; about: string; icon: LucideIcon }
/** Shown before any search, so the common apps are one click away. Slugs are Composio's. */
const popular: App[] = [
  { slug: "gmail", name: "Gmail", about: "Read and send email", icon: Mail },
  { slug: "outlook", name: "Outlook", about: "Microsoft email", icon: Mail },
  { slug: "googlecalendar", name: "Google Calendar", about: "Your events", icon: CalendarDays },
  { slug: "googledrive", name: "Google Drive", about: "Your files", icon: HardDrive },
  { slug: "googledocs", name: "Google Docs", about: "Documents", icon: FileText },
  { slug: "googlesheets", name: "Google Sheets", about: "Spreadsheets", icon: Sheet },
  { slug: "slack", name: "Slack", about: "Channels and messages", icon: MessageSquare },
  { slug: "microsoft_teams", name: "Microsoft Teams", about: "Chats and channels", icon: Users },
  { slug: "notion", name: "Notion", about: "Pages and databases", icon: NotebookPen },
  { slug: "github", name: "GitHub", about: "Issues and pull requests", icon: GitPullRequest },
  { slug: "linear", name: "Linear", about: "Issues and projects", icon: ListChecks },
  { slug: "jira", name: "Jira", about: "Tickets and sprints", icon: SquareKanban },
];

/** Apps the Dual can use: pick one, sign in through the browser, done. */
export function AppsSection({ api, server }: { api: DesktopApi; server?: string }) {
  const [state, setState] = useState<AppsState>();
  const [key, setKey] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<App[]>();
  const [waiting, setWaiting] = useState("");
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [askedFor, setAskedFor] = useState("");
  const keyInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let current = true;
    void api.apps().then((value) => { if (current) setState(value); }).catch((error: unknown) => {
      if (current) setProblem(message(error, "Could not read your apps."));
    });
    return () => { current = false; };
  }, [api]);

  // After Connect, watch for the browser sign-in to finish (at most ten minutes).
  useEffect(() => {
    if (!waiting) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > 600_000) return setWaiting("");
      void api.apps().then((value) => {
        setState(value);
        if (value.connections.some((item) => item.app === waiting && item.status === "ACTIVE")) setWaiting("");
      }).catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [api, waiting]);

  async function act(id: string, action: () => Promise<void>, fallback: string) {
    setBusy(id);
    setProblem("");
    try {
      await action();
    } catch (error) {
      setProblem(message(error, fallback));
    } finally {
      setBusy("");
    }
  }

  const hasKey = Boolean(state && state.key.source !== "missing");
  const ready = hasKey && !state?.error;
  const live = state?.connections.filter((item) => item.status === "ACTIVE" || pending(item.status)) ?? [];

  function connect(app: App) {
    if (!ready) {
      setAskedFor(app.name);
      keyInput.current?.focus();
      return;
    }
    void act(app.slug, async () => {
      await api.connectApp(app.slug);
      setWaiting(app.slug);
    }, `Could not connect ${app.name}.`);
  }

  function search(event: FormEvent) {
    event.preventDefault();
    if (query.trim()) void act("search", async () => {
      const found = await api.searchApps(query.trim());
      setResults(found.map((app) => ({ slug: app.slug, name: app.name, about: app.description, icon: Blocks })));
    }, "Could not search apps.");
  }

  const saveKey = () => void act("key", async () => {
    setState(await api.saveAppsKey(key));
    setKey("");
    setAskedFor("");
  }, "Could not save the key.");

  // Apps connected through search show up first, next to the popular ones.
  const others = [...new Set(live.map((item) => item.app))].filter((slug) => !popular.some((app) => app.slug === slug))
    .map((slug): App => ({ slug, name: appName(slug), about: "Connected", icon: Blocks }));

  const card = (app: App) => {
    const mine = live.filter((item) => item.app === app.slug);
    return <AppCard key={app.slug} api={api} app={app} connections={mine} busy={busy === app.slug} waiting={waiting === app.slug}
      connect={() => connect(app)} remove={() => void act(app.slug, async () => {
        let next = state;
        for (const item of mine) next = await api.disconnectApp(item.id);
        setState(next);
      }, `Could not remove ${app.name}.`)} />;
  };

  return (
    <div className="apps">
      <fieldset>
        <legend>Apps</legend>
        {server && <p className="settings-note">These are {server}'s own apps, separate from this computer's.</p>}
        <p className="settings-note">Sign in once, then enable the app for a counterpart. Enabled actions, including sending and deleting, run automatically.</p>

        {state && !hasKey && <div className={`setup-card ${askedFor ? "setup-card-asked" : ""}`}>
          <h4>{askedFor ? `One step before connecting ${askedFor}` : "Turn on apps"}</h4>
          <p>Apps connect through Composio, which keeps your sign-ins so the model never sees them. Paste your Composio API key once.</p>
          <div className="key-row">
            <input ref={keyInput} type="password" aria-label="Composio API key" autoComplete="off" placeholder="Composio API key" value={key}
              maxLength={4096} disabled={!state.key.available || busy === "key"} onChange={(event) => setKey(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && key.trim()) saveKey(); }} />
            <button type="button" className="button button-primary" disabled={!key.trim() || !state.key.available || busy === "key"} onClick={saveKey}>
              {busy === "key" ? "Checking" : "Turn on"}
            </button>
          </div>
          <button type="button" className="quiet-button" onClick={() => void api.openLink("https://platform.composio.dev")}>Get a free key at composio.dev</button>
          {!state.key.available && <p className="inline-error">Secure storage is unavailable on this device.</p>}
        </div>}
        {state?.error && <p className="inline-error">{state.error}</p>}
        {problem && <p className="inline-error" role="alert">{problem}</p>}
        {waiting && <p className="key-state" role="status">Finish signing in to {appName(waiting)} in your browser. This updates when you are done.</p>}

        <h4 className="apps-heading">Popular apps</h4>
        <ul className="app-grid">{[...others, ...popular].map(card)}</ul>

        {ready && <>
          <h4 className="apps-heading">More apps</h4>
          <form className="key-row" onSubmit={search}>
            <input type="search" aria-label="Search apps" placeholder="Search 1,000+ apps, for example Dropbox" maxLength={100} value={query}
              onChange={(event) => setQuery(event.target.value)} />
            <button type="submit" className="button button-line" disabled={!query.trim() || busy === "search"}><Search aria-hidden="true" />Search</button>
          </form>
          {results && (results.length ? <ul className="app-grid">{results.filter((app) => !popular.some((item) => item.slug === app.slug)).map(card)}</ul>
            : <p className="key-state">No apps match that search.</p>)}
        </>}
        <p className="settings-note">Logos belong to their owners, who are not connected with OpenDual and do not endorse it.</p>
        {!state && !problem && <SkeletonRows rows={3} label="Loading apps" />}

        {state && hasKey && <details className="apps-advanced">
          <summary>Composio key</summary>
          <p className="key-state">{state.key.source === "stored" ? (server ? `Saved on ${server}, where only OpenDual can read it.` : "Encrypted on this device.") : "Using COMPOSIO_API_KEY from the environment."}</p>
          <p className="settings-note">Saving or removing the key restarts OpenDual{server ? ` on ${server}` : ""} and stops active runs.</p>
          <div className="key-row">
            <input type="password" aria-label="New Composio API key" autoComplete="off" placeholder="Replace with a new key" value={key}
              maxLength={4096} disabled={!state.key.available} onChange={(event) => setKey(event.target.value)} />
            <button type="button" className="button button-line" disabled={!key.trim() || !state.key.available || busy === "key"} onClick={saveKey}>Save key</button>
          </div>
          {state.key.source === "stored" && <button type="button" className="quiet-button" onClick={() => void act("key", async () => {
            setState(await api.saveAppsKey(null));
            setResults(undefined);
          }, "Could not remove the key.")}>Remove saved key</button>}
        </details>}
      </fieldset>
    </div>
  );
}

function AppCard({ api, app, connections, busy, waiting, connect, remove }: {
  api: DesktopApi; app: App; connections: AppConnection[]; busy: boolean; waiting: boolean; connect: () => void; remove: () => void;
}) {
  const active = connections.some((item) => item.status === "ACTIVE");
  const [showTools, setShowTools] = useState(false);
  return <li className={`app-card ${active ? "app-card-on" : ""} ${showTools ? "app-card-open" : ""}`}>
    <Logo id={app.slug} name={app.name} icon={app.icon} />
    <span className="app-text">
      <strong>{app.name}</strong>
      <small>{active ? <><span className="dot dot-green" aria-hidden="true" />Connected</> : waiting || connections.length ? "Waiting for sign-in" : app.about}</small>
    </span>
    {active ? <span className="app-actions">
      <button type="button" className="quiet-button" aria-expanded={showTools} onClick={() => setShowTools(!showTools)}>Tools</button>
      <button type="button" className="quiet-button" disabled={busy} onClick={remove}>Remove</button>
    </span>
      : <button type="button" className="button button-line app-connect" disabled={busy || waiting} onClick={connect}>{busy ? "Opening" : "Connect"}</button>}
    {active && showTools && <AppTools api={api} app={app} />}
  </li>;
}

const toolClasses: Record<AppToolClass, string> = { read: "Reading", write: "Writing", external: "Acting outside this computer" };

/** An app's tools and the class each runs under, which the Approvals tab turns into run or ask. */
function AppTools({ api, app }: { api: DesktopApi; app: App }) {
  const [tools, setTools] = useState<AppToolSetting[]>();
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState("");
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let current = true;
    void api.appTools(app.slug).then((value) => { if (current) setTools(value); }).catch((error: unknown) => {
      if (current) setProblem(message(error, `Could not list the tools of ${app.name}.`));
    });
    return () => { current = false; };
    // The parent rebuilds `app` on every render, so the list reloads only when the app itself changes.
  }, [api, app.slug, app.name]);

  async function choose(tool: AppToolSetting, value: string) {
    // Choosing the class Composio suggests clears the owner's choice, so a later fix from Composio still applies.
    const suggested: AppToolClass = tool.readOnly ? "read" : "external";
    const chosen = value === suggested ? null : value as AppToolClass;
    setSaving(tool.slug);
    setProblem("");
    try {
      await api.setAppToolClass(tool.slug, chosen);
      setTools((list) => list?.map((item) => item.slug === tool.slug ? { ...item, class: value as AppToolClass, chosen: chosen !== null } : item));
    } catch (error) {
      setProblem(message(error, "Could not save the class."));
    } finally {
      setSaving("");
    }
  }

  const needle = filter.trim().toLowerCase();
  const shown = tools?.filter((tool) => !needle || `${tool.name} ${tool.slug}`.toLowerCase().includes(needle));
  return <div className="app-tools">
    <p className="settings-note">Composio marks which tools only read. Actions run automatically. Changing a class restarts OpenDual, which stops runs in progress.</p>
    {problem && <p className="inline-error" role="alert">{problem}</p>}
    {!tools && !problem && <SkeletonRows rows={2} compact label="Loading tools" />}
    {tools && <>
      <input type="search" aria-label={`Filter ${app.name} tools`} placeholder={`Filter ${tools.length} tools`} maxLength={100}
        value={filter} onChange={(event) => setFilter(event.target.value)} />
      <ul className="app-tool-list">{shown!.map((tool) => <li key={tool.slug}>
        <span className="app-text"><strong>{tool.name}</strong><small title={tool.description}>{tool.description || tool.slug}</small></span>
        <select aria-label={`Class for ${tool.name}`} value={tool.class} disabled={saving === tool.slug}
          onChange={(event) => void choose(tool, event.target.value)}>
          {(Object.keys(toolClasses) as AppToolClass[]).map((value) => <option key={value} value={value}>
            {toolClasses[value]}{value === (tool.readOnly ? "read" : "external") ? " (suggested)" : ""}
          </option>)}
        </select>
      </li>)}</ul>
    </>}
  </div>;
}
