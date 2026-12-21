import { useEffect, useRef, useState, type FormEvent } from "react";
import { BookOpen, Globe, GitPullRequest, Library, Server, Terminal, type LucideIcon } from "lucide-react";
import { Logo } from "./logo.tsx";
import type { DesktopApi, McpServerInfo } from "../shared/bridge.ts";

const message = (error: unknown, fallback: string) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")
  : fallback;

const commandExample = (windows: boolean) => `${windows ? "cmd.exe /d /c " : ""}npx -y @modelcontextprotocol/server-memory`;

interface Preset { name: string; title: string; about: string; url: string; token: "none" | "optional" | "required"; tokenUrl?: string; icon: LucideIcon }
/** Remote servers that work with no sign-in or with a token pasted once. */
const presets: Preset[] = [
  { name: "context7", title: "Context7", about: "Current docs for code libraries", url: "https://mcp.context7.com/mcp", token: "none", icon: Library },
  { name: "deepwiki", title: "DeepWiki", about: "Ask about GitHub repos", url: "https://mcp.deepwiki.com/mcp", token: "none", icon: BookOpen },
  { name: "github", title: "GitHub", about: "Issues and pull requests", url: "https://api.githubcopilot.com/mcp/", token: "required",
    tokenUrl: "https://github.com/settings/personal-access-tokens", icon: GitPullRequest },
  { name: "huggingface", title: "Hugging Face", about: "Models, datasets and Spaces", url: "https://huggingface.co/mcp", token: "optional",
    tokenUrl: "https://huggingface.co/settings/tokens", icon: Globe },
];

export function McpSection({ api, server: remote }: { api: DesktopApi; server?: string }) {
  const [servers, setServers] = useState<McpServerInfo[]>();
  const [kind, setKind] = useState<"url" | "command">("url");
  const [form, setForm] = useState({ name: "", url: "", token: "", command: "" });
  const [tokenFor, setTokenFor] = useState<Preset>();
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState("");
  const tokenInput = useRef<HTMLInputElement>(null);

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

  function pick(preset: Preset) {
    if (preset.token === "none") return void add({ name: preset.name, url: preset.url });
    setKind("url");
    setTokenFor(preset);
    setForm({ name: preset.name, url: preset.url, token: "", command: "" });
    setTimeout(() => tokenInput.current?.focus());
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void add(kind === "url" ? { name: form.name, url: form.url, ...(form.token ? { token: form.token } : {}) } : { name: form.name, command: form.command });
  }

  const added = new Set(servers?.map((server) => server.name));
  return (
    <div>
      <fieldset disabled={Boolean(busy)}>
        <legend>MCP servers</legend>
        <p className="settings-note">Give OpenDual tools from any server that speaks MCP. Adding one checks that it answers, then restarts OpenDual.
          {remote && ` These are ${remote}'s own, separate from this computer's.`}</p>
        {servers && servers.length > 0 && <ul className="device-list">
          {servers.map((server) => <li key={server.name} className="connected">
            <span><span className="server-name">{server.name}</span><small className="mono-meta">{server.target}{server.signedIn ? " · token saved" : ""}</small></span>
            <button type="button" className="quiet-button" onClick={() => {
              setBusy(server.name);
              void api.removeMcpServer(server.name).then(setServers, (error: unknown) => setProblem(message(error, "Could not remove the server.")))
                .finally(() => setBusy(""));
            }}>Remove</button>
          </li>)}
        </ul>}
        {servers?.length === 0 && <p className="key-state">No servers added yet.</p>}
        {done && <p className="key-state" role="status">{done}</p>}
        {problem && <p className="inline-error" role="alert">{problem}</p>}

        <h4 className="apps-heading">Quick add</h4>
        <ul className="app-grid">
          {presets.map((preset) => {
            const on = added.has(preset.name);
            return <li key={preset.name} className={`app-card ${on ? "app-card-on" : ""}`}>
              <Logo id={preset.name} name={preset.title} icon={preset.icon} />
              <span className="app-text"><strong>{preset.title}</strong>
                <small>{on ? <><span className="dot dot-green" aria-hidden="true" />Added</> : preset.token === "required" ? "Needs a token" : preset.about}</small>
              </span>
              {!on && <button type="button" className="button button-line app-connect" onClick={() => pick(preset)}>{busy === preset.name ? "Checking" : "Add"}</button>}
            </li>;
          })}
        </ul>

        <h4 className="apps-heading">{tokenFor ? `Add ${tokenFor.title}` : "Add your own"}</h4>
        <form className="mcp-form" onSubmit={submit}>
          {!tokenFor && !remote && <div className="segmented" role="radiogroup" aria-label="Server type">
            <label><input type="radio" name="mcp-kind" checked={kind === "url"} onChange={() => setKind("url")} /><Server aria-hidden="true" />Web address</label>
            <label><input type="radio" name="mcp-kind" checked={kind === "command"} onChange={() => setKind("command")} /><Terminal aria-hidden="true" />Command on this computer</label>
          </div>}
          <div className="settings-grid">
            <label>Name<input required maxLength={32} pattern="[A-Za-z0-9\-]+" placeholder="my-server" value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
            {kind === "url" ? <label>Address<input required type="url" maxLength={2048} placeholder="https://example.com/mcp" value={form.url}
              onChange={(event) => setForm({ ...form, url: event.target.value })} /></label>
              : <label>Command<input required maxLength={1000} placeholder={commandExample(navigator.platform.startsWith("Win"))} value={form.command}
                onChange={(event) => setForm({ ...form, command: event.target.value })} /></label>}
          </div>
          {kind === "url" && <label className="mcp-token">{tokenFor?.token === "required" ? "Token" : "Token (optional)"}
            <input ref={tokenInput} type="password" autoComplete="off" required={tokenFor?.token === "required"} maxLength={4096}
              placeholder="Sent as a Bearer token in the Authorization header" value={form.token} onChange={(event) => setForm({ ...form, token: event.target.value })} />
          </label>}
          <div className="mcp-actions">
            {tokenFor?.tokenUrl && <button type="button" className="quiet-button" onClick={() => void api.openLink(tokenFor.tokenUrl!)}>Create a {tokenFor.title} token</button>}
            {tokenFor && <button type="button" className="quiet-button" onClick={() => { setTokenFor(undefined); setForm({ name: "", url: "", token: "", command: "" }); }}>Cancel</button>}
            <button type="submit" className="button button-primary">{busy && !presets.some((preset) => preset.name === busy && preset.token === "none") ? "Checking" : "Add server"}</button>
          </div>
        </form>
        {kind === "command" && <p className="settings-note">Put a part that contains spaces in double quotes.</p>}
        <p className="settings-note">{remote ? `Tokens entered here are saved on ${remote}, where only OpenDual can read them. A server takes web addresses only, not commands.`
          : "Server settings are saved in tools.json. Tokens entered here are encrypted for this device."}</p>
      </fieldset>
    </div>
  );
}
