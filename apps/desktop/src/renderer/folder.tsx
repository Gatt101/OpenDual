import { useEffect, useId, useState } from "react";
import { FolderOpen } from "lucide-react";
import type { DesktopApi, FolderStatus } from "../shared/bridge.ts";
import { errorText } from "../shared/model-setup.ts";

const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** The one folder OpenDual's file tools work in, and the button that changes it. */
export function FolderPicker({ api, folder, changed, disabled }: {
  api: DesktopApi; folder: FolderStatus | undefined; changed: (folder: FolderStatus) => void; disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  /** A server's own folders. Its disk has no window to open here, so one is picked or named instead. */
  const [folders, setFolders] = useState<string[]>([]);
  const [path, setPath] = useState("");
  const list = useId();
  useEffect(() => {
    let current = true;
    void api.folders().then((value) => { if (current) setFolders(value); }, (error: unknown) => {
      if (current) setProblem(errorText(error, "Could not list the server's folders."));
    });
    return () => { current = false; };
  }, [api, folder?.path]);
  async function choose(chosen?: string) {
    setBusy(true);
    setProblem("");
    try {
      const next = await api.chooseFolder(chosen);
      if (next) changed(next);
      setPath("");
    } catch (error) {
      setProblem(errorText(error, "Could not use that folder."));
    } finally {
      setBusy(false);
    }
  }
  const own = !folder?.path || folder.own;
  /** A browser has no window onto the server's disk either. */
  const typed = !api.onDesktop && (folders.length > 0 || Boolean(api.signOut));
  return <>
    <div className="folder-picker">
      <span className="app-icon"><FolderOpen aria-hidden="true" /></span>
      <span className="app-text">
        <strong>{!folder ? "Loading…" : own ? "OpenDual's own folder" : nameOf(folder.path!)}</strong>
        <small title={folder?.path ?? undefined}>{!folder ? "" : own ? "Empty until something is saved there" : folder.path}</small>
      </span>
      {!typed && !api.onDesktop && <button type="button" className="button button-line" disabled={disabled || busy || !folder} onClick={() => void choose()}>
        {busy ? "Opening…" : own ? "Choose a folder" : "Change"}</button>}
    </div>
    {typed && <div className="key-row">
      <input aria-label="Folder on the server" list={list} maxLength={4096} placeholder={folders.length ? "Pick a folder, or name a new one" : "The folder's full path on the server"} value={path}
        disabled={disabled || busy} onChange={(event) => setPath(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault(); // this may sit inside another form
          if (path.trim()) void choose(path.trim());
        }} />
      <datalist id={list}>{folders.map((item) => <option key={item} value={item} />)}</datalist>
      <button type="button" className="button button-line" disabled={disabled || busy || !path.trim()} onClick={() => void choose(path.trim())}>{busy ? "Saving" : "Use folder"}</button>
    </div>}
    {api.onDesktop && <p className="settings-note">To change it, open Settings in OpenDual on your computer.</p>}
    {folders.length > 0 && <p className="settings-note">Project folders on this server are kept in {folders[0]}.</p>}
    {folder?.unavailable && <p className="inline-error">{folder.unavailable} can't be opened, so OpenDual is using its own folder. Reconnect the drive and restart OpenDual, or choose another folder.</p>}
    {problem && <p className="inline-error" role="alert">{problem}</p>}
  </>;
}
