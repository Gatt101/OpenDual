// OpenDual in a browser tab: the sign-in page, then the desktop app's own screens.
import { createRoot } from "react-dom/client";
import { App } from "../renderer/app.tsx";
import { OpenDualMark } from "../renderer/brand-mark.tsx";
import { applyTheme, readTheme } from "../renderer/theme.ts";
import { errorText } from "../shared/model-setup.ts";
import { onDesktop, signedIn, webApi } from "./api.ts";
import { SignInPage } from "./sign-in.tsx";
import "../renderer/style.css";

const root = createRoot(document.getElementById("root")!);
/** Counts the sign-in pages shown, so that each starts afresh. */
let pages = 0;
const show = (signed: boolean, code?: string, problem?: string) => root.render(<>
  <div className="title-bar"><OpenDualMark /><span>OpenDual</span></div>
  {signed ? <App api={window.openDual} /> : <SignInPage key={pages += 1} code={code} problem={problem} done={() => open(true)} />}
</>);

// The theme needs it at once. Where OpenDual runs is asked below.
window.openDual = webApi(() => show(false));
applyTheme(readTheme());

// A link pasted into this tab only changes what is after the #, which does not load the page again.
addEventListener("hashchange", () => { if (location.hash.startsWith("#code=")) location.reload(); });
const code = new URLSearchParams(location.hash.slice(1)).get("code") ?? undefined;
// Out of the address bar and the history, where someone could read it.
if (code) history.replaceState(null, "", location.pathname);
/** `entered`: a code was just accepted, so it is used up. */
function open(entered = false): void {
  const unused = entered ? undefined : code;
  void Promise.all([onDesktop(), signedIn()]).then(([desktop, signed]) => {
    window.openDual = webApi(() => show(false), desktop);
    show(signed, unused, entered && !signed ? "This browser did not stay signed in. Allow cookies for this address, then use a new code." : undefined);
  }).catch((error: unknown) => show(false, unused, errorText(error, "OpenDual can't be reached.")));
}
open();
