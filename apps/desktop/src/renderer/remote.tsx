import { useEffect, useState, type FormEvent } from "react";
import type { DesktopApi, RemoteState } from "../shared/bridge.ts";

const message = (error: unknown, fallback: string) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")
  : fallback;

/** Add the computers OpenDual runs on besides this one (the VPS install), reached over SSH. Switch from the sidebar. */
export function RemoteSection({ api }: { api: DesktopApi }) {
  const [state, setState] = useState<RemoteState>();
  const [form, setForm] = useState({ name: "", target: "", token: "" });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let current = true;
    void api.remote().then((value) => { if (current) setState(value); }, (error: unknown) => { if (current) setProblem(message(error, "Could not read your servers.")); });
    return () => { current = false; };
  }, [api]);

  async function act(change: () => Promise<RemoteState>, fallback: string) {
    setBusy(true);
    setProblem("");
    try {
      setState(await change()); // the window reloads a moment later, onto the other host's chats
    } catch (error) {
      setProblem(message(error, fallback));
      setBusy(false);
    }
  }

  function connect(event: FormEvent) {
    event.preventDefault();
    void act(() => api.connectRemote({ name: form.name, target: form.target, ...(form.token ? { token: form.token } : {}) }), "Could not connect.");
  }

  return (
    <fieldset disabled={busy}>
      <legend>Servers</legend>
      <p className="settings-note">Use OpenDual running on your own server as well as on this computer. Switch between them with the icons at the bottom of the sidebar.
        This app opens an SSH tunnel to a server, so nothing is exposed to the internet.</p>
      {state && state.servers.length > 0 && <ul className="device-list">
        {state.servers.map((server) => <li key={server.id} className={state.active === server.id ? "connected" : undefined}>
          <span><span className="server-name">{server.name}</span><small className="mono-meta">{server.target}{state.active === server.id ? " · in use" : ""}</small></span>
          {state.active !== server.id && <button type="button" className="quiet-button" onClick={() => void act(() => api.switchComputer(server.id), "Could not switch.")}>Use</button>}
          <button type="button" className="quiet-button" onClick={() => void act(() => api.removeRemote(server.id), "Could not remove the server.")}>Remove</button>
        </li>)}
      </ul>}
      {state?.active && <button type="button" className="button button-line" onClick={() => void act(() => api.switchComputer(null), "Could not switch.")}>Use this computer instead</button>}
      <h4 className="apps-heading">Add a server</h4>
      <form className="mcp-form" onSubmit={connect}>
        <div className="settings-grid">
          <label>Name<input required maxLength={60} placeholder="My VPS" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
          <label>SSH address<input required maxLength={121} placeholder="my-vps or me@203.0.113.7" value={form.target} onChange={(event) => setForm({ ...form, target: event.target.value })} /></label>
        </div>
        <label className="mcp-token">Host token (optional)
          <input type="password" autoComplete="off" maxLength={43} placeholder="Left empty, it is read from the server with sudo" value={form.token}
            onChange={(event) => setForm({ ...form, token: event.target.value })} />
        </label>
        <div className="mcp-actions"><button type="submit" className="button button-green">{busy ? "Connecting" : "Connect"}</button></div>
      </form>
      <p className="settings-note">A server is separate from this computer: it has its own chats, memory, keys, apps, MCP servers, project folder and phones. While you use it, Settings shows and changes the server's.
        Sign in with an SSH key (ssh-agent or your SSH config), and connect once in a terminal first so the server's host key is trusted.</p>
      {problem && <p className="inline-error" role="alert">{problem}</p>}
    </fieldset>
  );
}
