import { useEffect, useState } from "react";
import type { DesktopApi, DeviceCode, DevicesState } from "../shared/bridge.ts";
import { errorText } from "../shared/model-setup.ts";

const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** Lets the owner's other computers show this one's OpenDual in a browser. */
export function DevicesSection({ api }: { api: DesktopApi }) {
  const [state, setState] = useState<DevicesState>();
  /** The code that shows, and who was signed in before it. */
  const [offer, setOffer] = useState<DeviceCode & { before: string[] }>();
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [unread, setUnread] = useState("");
  const [done, setDone] = useState("");

  // The address comes and goes with Tailscale, and a browser signs in elsewhere.
  useEffect(() => {
    let current = true;
    const look = () => {
      setNow(Date.now());
      void api.devices().then((value) => { if (current) { setState(value); setUnread(""); } }, (error: unknown) => {
        if (current) setUnread(errorText(error, "Could not read who is signed in."));
      });
    };
    look();
    const timer = setInterval(look, 1500);
    return () => { current = false; clearInterval(timer); };
  }, [api]);

  // A code that is no longer showing must stop working, including when Settings closes.
  useEffect(() => {
    if (!offer) return;
    return () => { void api.cancelDeviceCode(offer.code).catch(() => {}); };
  }, [api, offer]);

  useEffect(() => {
    const signedIn = offer && state?.browsers.find(({ id }) => !offer.before.includes(id));
    if (!signedIn) return;
    setDone(signedIn.name);
    setOffer(undefined);
  }, [offer, state]);

  async function act(action: () => Promise<void>, fallback: string) {
    setBusy(true);
    setProblem("");
    try {
      await action();
    } catch (error) {
      setProblem(errorText(error, fallback));
    } finally {
      setBusy(false);
    }
  }

  const seconds = offer ? Math.max(0, Math.ceil((offer.expiresAt - now) / 1000)) : 0;
  return (
    <fieldset disabled={busy}>
      <legend>Other devices</legend>
      <label className="switch-row">
        Open this computer's OpenDual on your other computers
        <input type="checkbox" role="switch" className="switch" checked={state?.enabled ?? false} disabled={!state} onChange={(event) => {
          const enabled = event.target.checked;
          void act(async () => {
            setOffer(undefined);
            setDone("");
            setState(await api.setDevices(enabled));
          }, "Could not change this.");
        }} />
      </label>
      <p className="settings-note">You use it there in a browser such as Chrome, with the same chats and bots. Both computers need Tailscale, signed in with the same account, and this one must stay on with OpenDual open.</p>
      {state?.enabled && <>
        {state.error && <p className="inline-error">{state.error}</p>}
        {state.next && <button type="button" className="button button-line" onClick={() => void act(() => api.openLink(state.next!.url), "Could not open the page.")}>{state.next.label}</button>}
        {!state.error && !state.address && <p className="key-state" role="status">Getting an address from Tailscale…</p>}
        {state.address && (offer && seconds > 0 ? (
          <div className="device-code">
            <p>1. On the other computer, open <strong className="mono-meta">{state.address}</strong>{" "}
              <button type="button" className="quiet-button" onClick={() => void act(() => api.copyMessage(state.address!), "Could not copy the address.")}>Copy address</button></p>
            <p>2. Enter this code: <strong className="mono-meta">{offer.code}</strong></p>
            <p className="settings-note">It works once, for {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} more, while this page is open. Whoever enters it can do what you can, so do not share it.</p>
            <button type="button" className="quiet-button" onClick={() => setOffer(undefined)}>Hide code</button>
          </div>
        ) : (
          <button type="button" className="button button-line" onClick={() => void act(async () => {
            setDone("");
            const before = (await api.devices()).browsers.map(({ id }) => id);
            setOffer({ ...await api.deviceCode(), before });
            setNow(Date.now());
          }, "Could not make a code.")}>Add a computer</button>
        ))}
        {done && <p className="key-state" role="status">Signed in: {done}.</p>}
        {state.browsers.length > 0 && <ul className="device-list">
          {state.browsers.map(({ id, name, usedAt }) => <li key={id}>
            <span>{name}<small>Last used {dateFormat.format(usedAt)}</small></span>
            <button type="button" className="quiet-button" aria-label={`Sign out ${name}`} onClick={() => void act(async () => {
              setState(await api.signOutDevice(id));
            }, "Could not sign it out.")}>Sign out</button>
          </li>)}
        </ul>}
      </>}
      {(problem || unread) && <p className="inline-error" role="alert">{problem || unread}</p>}
    </fieldset>
  );
}
