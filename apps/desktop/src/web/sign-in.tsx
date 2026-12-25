import { useEffect, useState, type FormEvent } from "react";
import { errorText } from "../shared/model-setup.ts";
import { signIn } from "./api.ts";

/** Asks for the one-time code. `code` is the one from the link that was opened, which is used right away. */
export function SignInPage({ code: given = "", problem: before = "", done }: { code?: string; problem?: string; done: () => void }) {
  const [code, setCode] = useState(given);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(before);
  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!code.trim()) return;
    setBusy(true);
    setProblem("");
    try {
      await signIn(code);
      done();
    } catch (error) {
      setProblem(errorText(error, "Could not sign in."));
      setBusy(false);
    }
  }
  useEffect(() => { void submit(); }, []); // only a link brings a code along
  return <main className="sign-in">
    <form onSubmit={(event) => void submit(event)}>
      <h1>Sign in to OpenDual</h1>
      <p>Enter the one-time code from the computer or server your OpenDual runs on.</p>
      <label htmlFor="code">Code</label>
      <input id="code" value={code} onChange={(event) => setCode(event.target.value)} placeholder="XXXX-XXXX-XXXX" maxLength={40} required autoFocus
        autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} aria-describedby="code-help" />
      <button type="submit" className="button button-primary" disabled={busy || !code.trim()}>{busy ? "Signing in" : "Sign in"}</button>
      {problem && <p className="inline-error" role="alert">{problem}</p>}
      <div id="code-help" className="settings-note">
        <p>In the desktop app on that computer, open <strong>Settings → Other devices</strong> and choose <strong>Add a computer</strong>.</p>
        <p>To make a code with Docker, run this on the server, in the folder with <code>compose.yaml</code>:</p>
        <pre>sudo docker compose exec web opendual-web link</pre>
        <p>Without Docker, type <code>link</code> in the window where you started it. A code works once, for 10 minutes. This browser then stays signed in.</p>
      </div>
    </form>
  </main>;
}
