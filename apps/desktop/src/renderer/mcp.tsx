import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import { Plug, Plus, Search, Server, Terminal, Trash2 } from "lucide-react";
import { Logo } from "./logo.tsx";
import { findServers, mcpPresets, presetLogo, presetOf, type McpPreset } from "@opendual/protocol/mcp-catalog";
import type { DesktopApi, McpServerInfo } from "../shared/bridge.ts";

const message = (error: unknown, fallback: string) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")
  : fallback;

const commandExample = (windows: boolean) => `${windows ? "cmd.exe /d /c " : ""}npx -y @modelcontextprotocol/server-memory`;

export function McpSection({ api, server: remote }: { api: DesktopApi; server?: string }) {
  const [servers, setServers] = useState<McpServerInfo[]>();
  const [kind, setKind] = useState<"url" | "command">("url");
  const [form, setForm] = useState({ name: "", url: "", token: "", command: "" });
  const [tokenFor, setTokenFor] = useState<McpPreset>();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState("");
  const tokenInput = useRef<HTMLInputElement>(null);
  const addressInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let current = true;
    void api.mcpServers().then((value) => { if (current) setServers(value); }).catch((error: unknown) => {
      if (current) setProblem(message(error, "Could not read your MCP servers."));
    });
    return () => { current = false; };
  }, [api]);

  async function add(input: { name: string; url?: string; token?: string; command?: string }) {
    setBusy(input.name || "custom");
    setProblem("");
    setDone("");
    try {
      const result = await api.addMcpServer(input);
      setServers(result.servers);
      setDone(`Added ${input.name}: ${result.tools} ${result.tools === 1 ? "tool" : "tools"}. Enabled tools run automatically.`);
      setForm({ name: "", url: "", token: "", command: "" });
      setTokenFor(undefined);
    } catch (error) {
      setProblem(message(error, "Could not add the server."));
    } finally {
      setBusy("");
    }
  }

  function pick(preset: McpPreset) {
    if (preset.token === "none") return void add({ name: preset.name, url: preset.url });
    setKind("url");
    setTokenFor(preset);
    setForm({ name: preset.name, url: preset.url ?? "", token: "", command: "" });
    setTimeout(() => (preset.url ? tokenInput : addressInput).current?.focus());
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void add(kind === "url" ? { name: form.name, url: form.url, ...(form.token ? { token: form.token } : {}) } : { name: form.name, command: form.command });
  }

  const wanted = query.trim();
  const matches = findServers(wanted).filter((preset) => !servers?.some((server) => server.name === preset.name || server.target === preset.url));
  const mine = servers?.filter((server) => !wanted || `${server.name} ${presetOf(server.target, server.name)?.title ?? ""} ${server.target}`.toLowerCase().includes(wanted.toLowerCase())) ?? [];
  const lists = [
    { label: "Ready to use", presets: matches.filter(({ token }) => token !== "required") },
    { label: "Needs a token", presets: matches.filter(({ token }) => token === "required") },
  ].filter(({ presets }) => presets.length > 0);

  const address = <input ref={addressInput} required type="url" maxLength={2048} placeholder="https://example.com/mcp" value={form.url}
    onChange={(event) => setForm({ ...form, url: event.target.value })} />;
  const addForm = <>
    <h4 className="apps-heading">{tokenFor ? `Add ${tokenFor.title}` : "Add your own"}</h4>
    <form className="mcp-form" onSubmit={submit}>
      {!tokenFor && !remote && <div className="segmented" role="radiogroup" aria-label="Server type">
        <label><input type="radio" name="mcp-kind" checked={kind === "url"} onChange={() => setKind("url")} /><Server aria-hidden="true" />Web address</label>
        <label><input type="radio" name="mcp-kind" checked={kind === "command"} onChange={() => setKind("command")} /><Terminal aria-hidden="true" />Command on this computer</label>
      </div>}
      {!tokenFor && <div className="settings-grid">
        <label>Name<input required maxLength={32} pattern="[A-Za-z0-9\-]+" placeholder="my-server" value={form.name}
          onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
        {kind === "url" ? <label>Address{address}</label>
          : <label>Command<input required maxLength={1000} placeholder={commandExample(navigator.platform.startsWith("Win"))} value={form.command}
            onChange={(event) => setForm({ ...form, command: event.target.value })} /></label>}
      </div>}
      {tokenFor && !tokenFor.url && <label className="mcp-token">Address{address}</label>}
      {kind === "url" && <label className="mcp-token">{tokenFor?.token === "required" ? "Token" : "Token (optional)"}
        <input ref={tokenInput} type="password" autoComplete="off" required={tokenFor?.token === "required"} maxLength={4096}
          placeholder={tokenFor ? "Paste the token here" : "Sent as a Bearer token in the Authorization header"} value={form.token} onChange={(event) => setForm({ ...form, token: event.target.value })} />
      </label>}
      <div className="mcp-actions">
        {tokenFor?.tokenUrl && <button type="button" className="quiet-button" onClick={() => void api.openLink(tokenFor.tokenUrl!)}>{tokenFor.url ? `Create a ${tokenFor.title} token` : `Where to find these in ${tokenFor.title}`}</button>}
        {tokenFor && <button type="button" className="quiet-button" onClick={() => { setTokenFor(undefined); setForm({ name: "", url: "", token: "", command: "" }); }}>Cancel</button>}
        <button type="submit" className="button button-primary">{busy && !mcpPresets.some((preset) => preset.name === busy && preset.token === "none") ? "Checking" : "Add server"}</button>
      </div>
    </form>
    {kind === "command" && <p className="settings-note">Put a part that contains spaces in double quotes.</p>}
  </>;

  return (
    <div>
      <fieldset disabled={Boolean(busy)}>
        <legend>MCP servers</legend>
        <p className="settings-note">Extra tools for your Dual. Adding one restarts OpenDual.
          {remote && ` These are ${remote}'s own${api.signOut ? "" : ", separate from this computer's"}.`}</p>
        <label className="settings-search catalog-search"><Search aria-hidden="true" />
          <input type="search" aria-label="Search MCP servers" placeholder="Search servers, for example GitHub" maxLength={100} value={query}
            onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} /></label>
        {done && <p className="key-state" role="status">{done}</p>}
        {problem && <p className="inline-error" role="alert">{problem}</p>}
        {tokenFor && addForm}

        {mine.length > 0 && <>
          <h4 className="apps-heading">Added</h4>
          <ul className="connected-list">{mine.map((server) => {
            const preset = presetOf(server.target, server.name);
            // Two servers can share a listed address, so one the owner named keeps its name.
            const title = preset?.name === server.name ? preset.title : server.name;
            return <li key={server.name} className="connected-row">
              <Logo id={preset ? presetLogo(preset) : ""} name={server.name} icon={Plug} />
              <span className="app-text"><strong>{title}</strong>{!preset?.url && <small title={server.target}>{server.target}</small>}</span>
              <button type="button" className="icon-button" aria-label={`Remove ${title}`} title="Remove" onClick={() => {
                setBusy(server.name);
                void api.removeMcpServer(server.name).then(setServers, (error: unknown) => setProblem(message(error, "Could not remove the server.")))
                  .finally(() => setBusy(""));
              }}><Trash2 aria-hidden="true" /></button>
            </li>;
          })}</ul>
        </>}
        {lists.map(({ label, presets }) => <Fragment key={label}>
          <h4 className="apps-heading">{label}</h4>
          <ul className="app-grid">{presets.map((preset) => <li key={preset.name} className="app-card">
            <Logo id={presetLogo(preset)} name={preset.title} />
            <span className="app-text"><strong>{preset.title}</strong><small>{busy === preset.name ? "Checking" : preset.about}</small></span>
            <button type="button" className="icon-button app-add" aria-label={`Add ${preset.title}`} onClick={() => pick(preset)}><Plus aria-hidden="true" /></button>
          </li>)}</ul>
        </Fragment>)}
        {wanted && !lists.length && !mine.length && <p className="key-state" role="status">No server matches “{wanted}”. If you know its address, add it below.</p>}

        {!tokenFor && addForm}
        <p className="settings-note">{remote ? `Tokens entered here are saved on ${remote}, where only OpenDual can read them. ${api.onDesktop ? "From a browser, you can add web addresses only." : "A server takes web addresses only, not commands."}`
          : "Tokens are encrypted on this device."} Logos belong to their owners.</p>
      </fieldset>
    </div>
  );
}
