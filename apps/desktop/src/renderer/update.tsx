import { useCallback, useEffect, useState } from "react";
import type { DesktopApi, UpdateState } from "../shared/bridge.ts";
import { errorText } from "../shared/model-setup.ts";

const LOOK_MS = 3_000;
/** An update that has not come back by then needs the owner. */
const LONG_MS = 20 * 60_000;

/** Settings > Updates: the OpenDual these screens show and, while that is a server's, this app as well. */
export function UpdateSection({ api, server }: { api: DesktopApi; server?: string }) {
  const browser = Boolean(api.signOut);
  return <>
    <Update api={api} name={browser ? "OpenDual" : server ?? "OpenDual"} remote={Boolean(server)} />
    {server && !browser && <Update api={api} name="This app" app />}
  </>;
}

/** `remote` is one that runs on another computer: this screen stays open while that one updates. */
function Update({ api, name, app, remote }: { api: DesktopApi; name: string; app?: boolean; remote?: boolean }) {
  const [state, setState] = useState<UpdateState>();
  const [problem, setProblem] = useState("");
  /** The version an update began from, and when. */
  const [from, setFrom] = useState<{ version: string | null; at: number }>();
  const [done, setDone] = useState(false);

  const look = useCallback(() => api.update(app).then((next) => { setState(next); return next; }), [api, app]);
  useEffect(() => {
    let current = true;
    api.update(app).then((next) => {
      if (!current) return;
      setState(next);
      if (next.running) setFrom({ version: next.version, at: Date.now() }); // begun earlier, or on another device
    }, (error: unknown) => { if (current) setProblem(errorText(error, "Could not look for updates.")); });
    return () => { current = false; };
  }, [api, app]);

  useEffect(() => {
    if (!from) return;
    const timer = setInterval(() => {
      if (Date.now() - from.at > LONG_MS) {
        setFrom(undefined);
        return setProblem(remote ? "OpenDual has not come back yet. On the server, see why with: sudo opendual logs" : "The update is taking too long. Close OpenDual and open it again.");
      }
      // It does not answer while it is replaced, so a failed look says nothing.
      void look().then((next) => {
        if (next.version !== from.version) {
          setFrom(undefined);
          setDone(true);
          if (api.signOut) location.reload(); // the page itself is new as well
        } else if (!next.running) setFrom(undefined);
      }, () => {});
    }, LOOK_MS);
    return () => clearInterval(timer);
  }, [from, look, remote, api]);

  async function start() {
    setProblem("");
    try {
      const next = await api.startUpdate(app);
      setState(next);
      setFrom({ version: next.version, at: Date.now() });
    } catch (error) {
      setProblem(errorText(error, "The update did not start."));
    }
  }

  const updating = Boolean(from);
  const wrong = problem || (!updating && state?.problem);
  return <fieldset>
    <legend>{name}</legend>
    {!state ? !problem && <p className="settings-note" role="status">Looking for a newer version</p> : <>
      <p className="settings-note" role="status">
        {updating ? `Updating to ${state.latest ?? "the newest version"}${state.percent === undefined ? "" : `, ${state.percent}% downloaded`}. ${remote || api.signOut ? "This takes a few minutes. It goes on if you leave." : "OpenDual closes and opens again by itself."}`
          : done ? `Updated to ${state.version}.`
          : state.available ? <>Version {state.latest} is ready. {state.version ? `You have ${state.version}.` : ""} <button type="button" className="link-button"
            onClick={() => void api.openLink(`https://github.com/Gatt101/OpenDual/releases/tag/v${state.latest}`).catch(() => {})}>See what is new</button></>
          : state.latest ? `Version ${state.version}. You have the newest one.` : state.version ? `Version ${state.version}.` : "This runs from its source."}
      </p>
      {state.available && !updating && !done && (state.button
        ? <><div className="status-actions"><button type="button" className="button button-primary" onClick={() => void start()}>Update</button></div>
          <p className="settings-note">Your chats, memory and settings stay.{(remote || api.signOut) && !api.onDesktop ? " A copy of them is made first." : ""} OpenDual is away for a moment.</p></>
        : state.manual && <><p className="settings-note">To update, run this where OpenDual is installed:</p><pre className="status-report">{state.manual}</pre></>)}
    </>}
    {wrong && <p className="inline-error" role="alert">{wrong}</p>}
  </fieldset>;
}
