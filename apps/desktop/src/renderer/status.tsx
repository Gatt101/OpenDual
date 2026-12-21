import { useEffect, useState } from "react";
import { DEFAULT_COUNTERPART_ID, type PromptPreview, type Settings } from "@opendual/protocol";
import type { AppsState, DesktopApi, HostStatus, PhoneState } from "../shared/bridge.ts";
import { ChatGptConnection, useChatGpt } from "./chatgpt.tsx";
import { checkConnection, errorText, presetOf, type Check } from "../shared/model-setup.ts";


/** How the host, the model, connected apps and the phone are doing, with a way to retry each. */
export function StatusSection({ api, server }: { api: DesktopApi; server?: string }) {
  const [host, setHost] = useState<HostStatus>();
  const [settings, setSettings] = useState<Settings>();
  const [check, setCheck] = useState<Check & { testing?: boolean }>();
  const [apps, setApps] = useState<AppsState>();
  const [phone, setPhone] = useState<PhoneState>();
  const [report, setReport] = useState<string>();
  const [prompt, setPrompt] = useState<PromptPreview>();
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [refresh, again] = useState(0);

  useEffect(() => {
    let current = true;
    const keep = <T,>(set: (value: T) => void) => (value: T) => { if (current) set(value); };
    setCheck(undefined);
    void api.status().then((status) => {
      if (!current) return;
      setHost(status);
      if (!status.running) { setSettings(undefined); return; }
      void api.settings().then(keep(setSettings), () => {});
    });
    void api.apps().then(keep(setApps), () => {});
    void api.phone().then(keep(setPhone), () => {});
    return () => { current = false; };
  }, [api, refresh]);

  async function act(name: string, action: () => Promise<unknown>) {
    setBusy(name);
    setProblem("");
    try {
      await action();
    } catch (error) {
      setProblem(errorText(error, "That did not work."));
    } finally {
      setBusy("");
    }
  }

  async function test(current: Settings) {
    setCheck({ ok: false, text: "Testing…", testing: true });
    const outcome = await api.models(current.provider, current.baseUrl).then((models) => ({ models }),
      (error: unknown) => ({ error: errorText(error, "Could not reach the provider.") }));
    setCheck(checkConnection(current, outcome));
  }

  const chatGpt = useChatGpt(api, settings?.provider === "codex");
  return <>
    <fieldset>
      <legend>{server ? "OpenDual on your server" : "Local host"}</legend>
      <p className="key-state"><span className={`dot ${host?.running ? "dot-green" : ""}`} /> {!host ? "Checking…"
        : host.running ? `Running on ${server ?? "this computer"}` : `Not running: ${host.error ?? "unknown error"}`}</p>
      <p className="settings-note">{server ? `This app is OpenDual ${host?.version ?? ""}. Conversations, memory and settings shown here are kept on ${server}.`
        : `OpenDual ${host?.version ?? ""}. Your conversations, memory and settings are in the data folder. Updates keep it; uninstalling does not delete it.`}</p>
      <div className="status-actions">
        <button type="button" className="button button-line" disabled={Boolean(busy)}
          onClick={() => void act("restart", async () => { setHost(await api.restartHost()); again((count) => count + 1); })}>
          {busy === "restart" ? "Restarting" : "Restart host"}</button>
        {!server && <button type="button" className="quiet-button" onClick={() => void act("folder", () => api.openDataFolder())}>Open data folder</button>}
      </div>
      <p className="settings-note">Restarting stops runs that are in progress.</p>
    </fieldset>
    <fieldset>
      <legend>Model</legend>
      {!settings ? <p className="key-state">{host?.running === false ? "Start the host to check the model." : "Checking…"}</p> : <>
        <p className="key-state">{presetOf(settings).name} · {settings.model === "default" && settings.provider === "codex" ? "Automatic model" : settings.model}</p>
        {settings.provider === "codex" ? <ChatGptConnection api={api} chatGpt={chatGpt} server={server} /> : <div className="test-row">
          <button type="button" className="button button-line" disabled={check?.testing} onClick={() => void test(settings)}>Test connection</button>
          {check && <p role="status" className={check.ok || check.testing ? "key-state" : "inline-error"}>{check.text}{check.next && <><br />{check.next}</>}</p>}
        </div>}
      </>}
    </fieldset>
    <fieldset>
      <legend>Connected apps</legend>
      {!apps ? <p className="key-state">Checking…</p> : apps.key.source === "missing" && !apps.error ? <p className="key-state">No apps connected. Add a Composio key under Apps.</p> : <>
        {apps.error && <p className="inline-error">{apps.error}</p>}
        {!apps.connections.length && !apps.error && <p className="key-state">No apps connected yet.</p>}
        <ul className="status-list">{apps.connections.map((connection) => <li key={connection.id}>
          <span><span className={`dot ${connection.status === "ACTIVE" ? "dot-green" : ""}`} /> {connection.app}{connection.alias ? ` · ${connection.alias}` : ""}</span>
          {connection.status === "ACTIVE" ? <span className="settings-note">Connected</span>
            : <button type="button" className="quiet-button" disabled={Boolean(busy)}
              onClick={() => void act(connection.id, () => api.connectApp(connection.app))}>Reconnect</button>}
        </li>)}</ul>
        {apps.connections.some(({ status }) => status !== "ACTIVE") && <p className="settings-note">Reconnect opens the app's sign-in page in your browser.
          Check again here when you are done.</p>}
      </>}
    </fieldset>
    <fieldset>
      <legend>Phone</legend>
      <p className="key-state">{!phone ? "Checking…" : !phone.enabled ? "Phone access is off."
        : `${phone.running ? "Listening for your phone" : "Not listening"} · ${phone.devices.filter(({ status }) => status === "paired").length} paired`}</p>
      {phone?.error && <p className="inline-error">{phone.error}</p>}
    </fieldset>
    <fieldset>
      <legend>What your Dual reads</legend>
      <p className="settings-note">The instructions your Dual gets before every chat, exactly as the model receives them. Useful when an answer seems off.</p>
      <div className="status-actions">
        <button type="button" className="button button-line" disabled={Boolean(busy) || host?.running === false}
          onClick={() => void act("prompt", async () => setPrompt(await api.prompt(DEFAULT_COUNTERPART_ID)))}>
          {prompt ? "Refresh" : "Show instructions"}</button>
      </div>
      {prompt && prompt.map((section) => <details key={section.id}>
        <summary>{section.label} · {section.chars.toLocaleString()} characters</summary>
        <pre className="status-report">{section.text}</pre>
      </details>)}
    </fieldset>
    <fieldset>
      <legend>Report a problem</legend>
      <p className="settings-note">Copies versions and settings states for a bug report. It leaves out keys, messages, notes, memory and account names.</p>
      <div className="status-actions">
        <button type="button" className="button button-line" disabled={Boolean(busy)}
          onClick={() => void act("report", async () => setReport(await api.copyDiagnostics()))}>Copy diagnostics</button>
        <button type="button" className="quiet-button" onClick={() => again((count) => count + 1)}>Check again</button>
      </div>
      {report && <><p className="key-state" role="status">Copied. Paste it into your bug report.</p><pre className="status-report">{report}</pre></>}
      {problem && <p className="inline-error" role="alert">{problem}</p>}
    </fieldset>
  </>;
}
