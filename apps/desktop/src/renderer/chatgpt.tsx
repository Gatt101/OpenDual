// Connecting a ChatGPT plan: one button, OpenAI's own sign-in page in the browser, then the account's name here.
import { useEffect, useRef, useState } from "react";
import type { CodexStatus } from "@opendual/protocol";
import type { DesktopApi } from "../shared/bridge.ts";
import { errorText } from "../shared/model-setup.ts";

const CODEX_PAGE = "https://openai.com/codex/";
const POLL_MS = 1_500;

/** The ChatGPT connection, kept current while the owner signs in. Looked up only when `on`. */
export function useChatGpt(api: DesktopApi, on = true) {
  const [status, setStatus] = useState<CodexStatus>();
  const [problem, setProblem] = useState("");
  const [checks, setChecks] = useState(0);
  /** While Codex opens the page, so a second click cannot replace the first sign-in. */
  const [busy, setBusy] = useState(false);
  /** The same, at once: a click on a label reaches it twice, before anything is drawn again. */
  const acting = useRef(false);
  useEffect(() => {
    if (!on) return;
    let current = true;
    setStatus(undefined);
    void api.codexStatus().then((value) => { if (current) setStatus(value); }, (error: unknown) => {
      if (!current) return;
      setProblem(errorText(error, "Could not check ChatGPT."));
      setStatus({ found: true, signedIn: null, signingIn: false, problem: null });
    });
    return () => { current = false; };
  }, [api, on, checks]);
  useEffect(() => {
    if (!on || !status?.signingIn) return;
    let current = true;
    const timer = setTimeout(() => {
      // A failed look keeps the old status as a new object, so the next look still follows.
      void api.codexStatus().catch(() => ({ ...status })).then((value) => { if (current) setStatus(value); });
    }, POLL_MS);
    return () => { current = false; clearTimeout(timer); };
  }, [api, on, status]);

  const act = (action: () => Promise<CodexStatus>, failed = "Could not open the ChatGPT sign-in.") => {
    if (acting.current) return;
    acting.current = true;
    setProblem("");
    setBusy(true);
    void action().then(setStatus, (error: unknown) => setProblem(errorText(error, failed))).finally(() => { acting.current = false; setBusy(false); });
  };
  const connect = () => act(() => api.connectChatGpt());
  return {
    status, busy, problem: problem || status?.problem || "",
    recheck: () => { setProblem(""); setChecks((count) => count + 1); },
    connect,
    /** For a click on the ChatGPT choice itself: straight to the sign-in page, unless connected, already on the way, or not known. */
    choose: () => { if (status?.found && !status.signedIn && !status.signingIn && !problem && !status.problem) connect(); },
    disconnect: () => act(() => api.disconnectChatGpt(), "Could not disconnect ChatGPT."),
    cancel: () => act(() => api.cancelChatGpt()),
  };
}

/** What to do next to use a ChatGPT plan, or which account is connected. */
export function ChatGptConnection({ api, chatGpt, server }: { api: DesktopApi; chatGpt: ReturnType<typeof useChatGpt>; server?: string }) {
  const { status, busy, problem, recheck, connect, cancel, disconnect } = chatGpt;
  return <div className="chatgpt" role="status">
    {!status ? <p>Checking ChatGPT…</p>
      : !status.found && api.onDesktop ? <>
        <p>ChatGPT sign-in goes through OpenAI's Codex app, which isn't on {server} yet. Install it there, then connect ChatGPT in OpenDual on that computer.</p>
        <button type="button" className="quiet-button" onClick={recheck}>Check again</button>
      </> : !status.found && server ? <>
        <p>ChatGPT sign-in goes through OpenAI's Codex, which isn't on {server} yet. On the server, run <code>sudo opendual setup</code> and choose codex once.</p>
        <button type="button" className="quiet-button" onClick={recheck}>Check again</button>
      </> : !status.found ? <>
        <p>ChatGPT sign-in goes through OpenAI's Codex app, which isn't on this computer yet. Install it, then check again.</p>
        <button type="button" className="button button-line" onClick={() => void api.openLink(CODEX_PAGE).catch(() => {})}>Get Codex</button>
        <button type="button" className="quiet-button" onClick={recheck}>Check again</button>
      </> : status.signingIn ? <>
        <p>Finish in your browser: choose your ChatGPT account and allow access. This updates by itself.</p>
        {status.code && <p>When the page asks for a code, enter <strong className="mono-meta">{status.code}</strong>. Never share it.</p>}
        <button type="button" className="button button-line" disabled={busy} onClick={connect}>Open the page again</button>
        <button type="button" className="quiet-button" disabled={busy} onClick={cancel}>Cancel</button>
      </> : status.signedIn ? <>
        <p><span className="dot dot-green" /> Connected: {status.signedIn}</p>
        <button type="button" className="quiet-button" disabled={busy} onClick={connect}>Use another account</button>
        <button type="button" className="quiet-button" disabled={busy} onClick={disconnect}>Disconnect</button>
      </> : <>
        <p>Use the ChatGPT plan you already pay for. You sign in on OpenAI's own page, so OpenDual never sees your password.</p>
        <button type="button" className="button button-primary" disabled={busy} onClick={connect}>{busy ? "Opening…" : "Connect ChatGPT"}</button>
      </>}
    {problem && !status?.signingIn && <p className="inline-error">{problem}</p>}
    {status?.found && <p className="settings-note">This sign-in is only for OpenDual. Codex in your terminal keeps its own.</p>}
  </div>;
}
