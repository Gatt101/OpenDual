import { useEffect, useState } from "react";
import type { DesktopApi, PairingView, PhoneState } from "../shared/bridge.ts";

const message = (error: unknown, fallback: string) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")
  : fallback;
const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** Drawn as inline SVG: no image URL, so the window's content security policy stays strict. */
export function QrCode({ qr }: { qr: PairingView["qr"] }) {
  const quiet = 4;
  const size = qr.size + quiet * 2;
  let path = "";
  qr.dark.forEach((dark, index) => {
    if (dark) path += `M${(index % qr.size) + quiet} ${Math.floor(index / qr.size) + quiet}h1v1h-1z`;
  });
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Pairing code for the OpenDual app" shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

export function PhoneSection({ api, server }: { api: DesktopApi; server?: string }) {
  const [state, setState] = useState<PhoneState>();
  const [offer, setOffer] = useState<PairingView>();
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [paired, setPaired] = useState("");

  useEffect(() => {
    let current = true;
    void api.phone().then((value) => { if (current) setState(value); }).catch((error: unknown) => {
      if (current) setProblem(message(error, "Could not read phone access."));
    });
    return () => { current = false; };
  }, [api]);

  // A code that is no longer showing must stop working, including when Settings closes.
  useEffect(() => {
    if (!offer) return;
    return () => { void api.cancelPairing(offer.deviceId).catch(() => {}); };
  }, [api, offer]);

  // While a code is showing, watch for the phone to finish pairing.
  useEffect(() => {
    if (!offer) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      void api.phone().then((value) => {
        setState(value);
        const device = value.devices.find((item) => item.id === offer.deviceId && item.status === "paired");
        if (device) {
          setPaired(device.name ?? "your phone");
          setOffer(undefined);
        }
      }).catch(() => {});
    }, 1500);
    return () => clearInterval(timer);
  }, [api, offer]);

  async function act(action: () => Promise<void>, fallback: string) {
    setBusy(true);
    setProblem("");
    try {
      await action();
    } catch (error) {
      setProblem(message(error, fallback));
    } finally {
      setBusy(false);
    }
  }

  const seconds = offer ? Math.max(0, Math.ceil((offer.expiresAt - now) / 1000)) : 0;
  const devices = state?.devices.filter((device) => device.status === "paired") ?? [];
  return (
    <fieldset disabled={busy}>
      <legend>Phone</legend>
      <label className="phone-toggle">
        <input type="checkbox" checked={state?.enabled ?? false} disabled={!state} onChange={(event) => {
          const enabled = event.target.checked;
          void act(async () => {
            setOffer(undefined);
            setState(await api.setPhone(enabled));
          }, "Could not change phone access.");
        }} />
        Let a paired phone reach OpenDual on {server ?? "this network"}
      </label>
      <p className="settings-note">{server
        ? `Your phone talks to ${server} over Tailscale, encrypted with a key from the pairing code. Install Tailscale on the server and on your phone first, with the same account. Phones paired with this computer stay with this computer.`
        : "Your phone talks to this computer directly, encrypted with a key from the pairing code. Windows may ask whether OpenDual can use your network: allow private networks only."}</p>
      {state?.error && <p className="inline-error">{state.error}</p>}
      {state?.running && <>
        <p className="key-state">Reachable at {state.urls.length ? state.urls.map((url) => url.replace("http://", "")).join(", ") : "no network address yet"}</p>
        {offer && seconds > 0 ? (
          <div className="pairing">
            <QrCode qr={offer.qr} />
            <div>
              <p>Open the OpenDual app on your phone and scan this code.</p>
              <p className="settings-note">It works once, for {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} more. Anyone who sees it can pair, so do not share it.</p>
              <button type="button" className="quiet-button" onClick={() => setOffer(undefined)}>Hide code</button>
            </div>
          </div>
        ) : (
          <button type="button" className="button button-line" onClick={() => void act(async () => {
            setPaired("");
            setOffer(await api.pairPhone());
            setNow(Date.now());
          }, "Could not create a pairing code.")}>Pair a phone</button>
        )}
        {paired && <p className="key-state" role="status">Paired with {paired}.</p>}
      </>}
      {devices.length > 0 && <ul className="device-list">
          {devices.map((device) => <li key={device.id}>
            <span>{device.name}<small>Paired {device.pairedAt ? dateFormat.format(device.pairedAt) : ""}</small></span>
            <button type="button" className="quiet-button" onClick={() => void act(async () => {
              setState(await api.revokePhone(device.id));
            }, "Could not remove the device.")}>Remove</button>
          </li>)}
        </ul>}
      {problem && <p className="inline-error" role="alert">{problem}</p>}
    </fieldset>
  );
}
