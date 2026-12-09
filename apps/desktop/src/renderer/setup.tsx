import { useEffect, useRef, useState, type FormEvent } from "react";
import { BellRing, FolderOpen, ListChecks, NotebookPen } from "lucide-react";
import type { CodexStatus, ModelOption, Settings } from "@opendual/protocol";
import type { CredentialState, DesktopApi } from "../shared/bridge.ts";
import { checkConnection, codexNextStep, errorText, isLocal, presetOf, presets, webAddress, zones, type Check } from "../shared/model-setup.ts";

type Step = "profile" | "model" | "first";
const STEP_KEY = "opendual.setup";

/** Where to pick up: the profile is saved in Settings, the model step is remembered on this computer. */
function resumeAt(settings: Settings): Step {
  if (!settings.owner) return "profile";
  try { return localStorage.getItem(STEP_KEY) === "first" ? "first" : "model"; } catch { return "model"; }
}
function remember(step: Step | null) {
  try { if (step) localStorage.setItem(STEP_KEY, step); else localStorage.removeItem(STEP_KEY); } catch { /* setup resumes at the model step */ }
}

export const firstTasks = [
  { icon: NotebookPen, label: "Save a note", text: "Save a note: try OpenDual's reminders this week" },
  { icon: BellRing, label: "Set a reminder", text: "Remind me in ten minutes to stretch" },
];
/** Codex has its own tools, not OpenDual's notes and reminders, so its first tasks use what it has. */
export const codexTasks = [
  { icon: FolderOpen, label: "Look around", text: "List the files in my workspace and say what each one is for" },
  { icon: ListChecks, label: "Plan my day", text: "Help me plan today. Ask me what I need to get done first." },
];

/** First-run setup: who the owner is, which model to use, and a first task that shows an approval. */
export function Setup({ api, initial, finish }: { api: DesktopApi; initial: Settings; finish: (settings: Settings, draft?: string) => void }) {
  const [settings, setSettings] = useState(initial);
  const [step, setStep] = useState<Step>(() => resumeAt(initial));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function save(change: Partial<Settings>, next?: Step) {
    setBusy(true);
    setProblem("");
    try {
      const saved = await api.saveSettings({ ...settings, ...change });
      setSettings(saved);
      if (next) { remember(next); setStep(next); }
      return saved;
    } catch (error) {
      setProblem(errorText(error, "Could not save."));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  async function done(draft?: string) {
    const saved = await save({ setupDone: true });
    if (!saved) return;
    remember(null);
    finish(saved, draft);
  }

  const index = ["profile", "model", "first"].indexOf(step);
  return (
    <div className="setup">
      <div className="setup-card">
        <div className="brand"><span className="brand-mark" aria-hidden="true" /><span>OpenDual</span>
          <span className="setup-progress" aria-label={`Step ${index + 1} of 3`}>{index + 1} / 3</span></div>
        {step === "profile" && <Profile settings={settings} busy={busy} save={(owner) => void save({ owner }, "model")} />}
        {step === "model" && <Model api={api} settings={settings} busy={busy} back={() => setStep("profile")}
          later={() => { remember("first"); setStep("first"); }} save={(change) => void save(change, "first")} />}
        {step === "first" && <section aria-labelledby="setup-title">
          <h1 id="setup-title">Try a first task</h1>
          <p>Pick one. OpenDual puts it in the message box for you to send.</p>
          <div className="setup-tasks">
            {(settings.provider === "codex" ? codexTasks : firstTasks).map(({ icon: Icon, label, text }) => <button type="button" key={label} disabled={busy} onClick={() => void done(text)}>
              <Icon aria-hidden="true" /><strong>{label}</strong><span>{text}</span>
            </button>)}
          </div>
          {settings.provider === "codex"
            ? <p className="settings-note">Codex runs its own tools inside its own sandbox, so it does not ask before acting, and it starts
              read-only. With an API-key model, OpenDual asks before anything that writes or acts, and you approve it in the chat.</p>
            : <p className="settings-note">Saving a note writes to a file, so OpenDual asks first: an approval card appears in the chat,
              and nothing happens until you choose Approve. The timeline on the right shows each step it took.</p>}
          <p className="settings-note">Pair your phone and connect apps such as Gmail or Google Calendar any time in Settings.</p>
          <div className="setup-actions">
            <button type="button" className="quiet-button" onClick={() => setStep("model")}>Back</button>
            <button type="button" className="button button-line" disabled={busy} onClick={() => void done()}>Skip and start</button>
          </div>
        </section>}
        {problem && <p className="inline-error" role="alert">{problem}</p>}
      </div>
    </div>
  );
}

function Profile({ settings, busy, save }: { settings: Settings; busy: boolean; save: (owner: NonNullable<Settings["owner"]>) => void }) {
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [name, setName] = useState(settings.owner?.name ?? "");
  const [timeZone, setTimeZone] = useState(settings.owner?.timeZone ?? local);
  return <form aria-labelledby="setup-title" onSubmit={(event) => { event.preventDefault(); save({ name: name.trim(), timeZone }); }}>
    <h1 id="setup-title">Welcome to OpenDual</h1>
    <p>Your assistant runs on this computer. Tell it who it works for.</p>
    <fieldset disabled={busy}>
      <div className="settings-grid">
        <label>Your name<input required autoFocus maxLength={80} value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label>Time zone<select value={timeZone} onChange={(event) => setTimeZone(event.target.value)}>
          {zones(timeZone).map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
        </select></label>
      </div>
    </fieldset>
    <h2 className="apps-heading">What stays on this computer</h2>
    <ul className="setup-list">
      <li>Your conversations, notes, memory, reminders and settings, in OpenDual's data folder.</li>
      <li>API keys, encrypted with Windows' protection for your account.</li>
      <li>What you send to a model goes to the provider you choose next. A local model such as Ollama keeps it here too.</li>
    </ul>
    <div className="setup-actions"><span /><button type="submit" className="button button-green" disabled={busy || !name.trim()}>Continue</button></div>
  </form>;
}

function Model({ api, settings, busy, back, later, save }: {
  api: DesktopApi; settings: Settings; busy: boolean; back: () => void; later: () => void;
  save: (change: Partial<Settings>) => void;
}) {
  const [choice, setChoice] = useState(() => ({ provider: settings.provider, baseUrl: settings.baseUrl, model: settings.model }));
  // "Other server" with no address yet would read as OpenAI, so it is remembered apart from the address.
  const [custom, setCustom] = useState(() => presetOf(settings).id === "custom");
  const preset = custom ? presets.at(-1)! : presetOf(choice);
  const [codex, setCodex] = useState<CodexStatus>();
  const [codexChecks, recheck] = useState(0);
  const [credential, setCredential] = useState<CredentialState>();
  const [key, setKey] = useState("");
  const [models, setModels] = useState<ModelOption[]>([]);
  const [check, setCheck] = useState<Check & { testing?: boolean }>();
  const [saving, setSaving] = useState(false);
  const [keySaves, keySaved] = useState(0);
  /** Bumped on every change, so a test that finishes after the choice changed is ignored. */
  const tests = useRef(0);

  // Codex is looked for first: someone with a ChatGPT plan needs no key.
  useEffect(() => {
    let current = true;
    setCodex(undefined);
    void api.codexStatus().then((value) => { if (current) setCodex(value); }, () => { if (current) setCodex({ found: false, signedIn: null }); });
    return () => { current = false; };
  }, [api, codexChecks]);
  useEffect(() => {
    let current = true;
    setCredential(undefined);
    // Without an address, a custom server's key would be looked up (and saved) for OpenAI.
    if (choice.provider === "codex" || (custom && !webAddress(choice.baseUrl))) return;
    void api.credential(choice.provider, choice.baseUrl).then((value) => { if (current) setCredential(value); }, () => {});
    return () => { current = false; };
  }, [api, choice.provider, choice.baseUrl, custom]);
  useEffect(() => {
    tests.current += 1;
    setCheck(undefined);
  }, [choice.provider, choice.baseUrl, choice.model, credential?.source]);
  useEffect(() => {
    let current = true;
    setModels([]);
    // The list needs a key, except from Codex and local servers.
    if (choice.provider !== "codex" && !isLocal(choice.baseUrl) && (credential?.source ?? "missing") === "missing") return;
    void api.models(choice.provider, choice.baseUrl).then((list) => { if (current) setModels(list); }, () => {});
    return () => { current = false; };
  }, [api, choice.provider, choice.baseUrl, credential?.source, keySaves]);

  function pick(id: string) {
    const next = presets.find((item) => item.id === id)!;
    setCustom(next.id === "custom");
    setKey(""); // a key typed for one server is never saved for another
    setChoice({ provider: next.provider, baseUrl: next.baseUrl, model: next.provider === "codex" ? "default" : "" });
  }

  async function saveKey(event: FormEvent) {
    event.preventDefault();
    if (choice.provider === "codex" || !addressed) return;
    setSaving(true);
    try {
      setCredential(await api.saveKey(choice.provider, key, choice.baseUrl));
      setKey("");
      // A replaced key is untested, even though the key state stays "stored".
      tests.current += 1;
      setCheck(undefined);
      keySaved((count) => count + 1);
    } catch (error) {
      setCheck({ ok: false, text: errorText(error, "Could not save the key.") });
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    const tested = ++tests.current;
    setCheck({ ok: false, text: "Testing…", testing: true });
    const outcome = await api.models(choice.provider, choice.baseUrl).then((list) => ({ models: list }),
      (error: unknown) => ({ error: errorText(error, "Could not reach the provider.") }));
    if (tested !== tests.current) return;
    if ("models" in outcome) setModels(outcome.models);
    setCheck(checkConnection(choice, outcome));
  }

  const codexStep = codex && codexNextStep(codex);
  const needsKey = choice.provider !== "codex" && !isLocal(choice.baseUrl) && preset.id !== "custom";
  const addressed = !custom || webAddress(choice.baseUrl);
  // Some providers list models without a key, so a listed model alone does not prove the key works.
  // ponytail: a missing key is caught here, a wrong one only on the first run; a one-token request would catch both.
  const ready = choice.provider === "codex" ? Boolean(codex && !codexStep)
    : addressed && Boolean(check?.ok) && (!needsKey || (credential?.source ?? "missing") !== "missing");
  return <section aria-labelledby="setup-title">
    <h1 id="setup-title">Choose a model</h1>
    <p>OpenDual thinks with a model you choose. Use your ChatGPT plan through Codex, an API key, or a model on this computer.</p>
    <p className="key-state">{!codex ? "Looking for Codex…" : codexStep ? "Codex is not ready on this computer." : `Codex is ready: ${codex.signedIn}.`}
      {codex && !codexStep && choice.provider !== "codex" && <> <button type="button" className="quiet-button" onClick={() => pick("codex")}>Use Codex</button></>}
      {codexStep && choice.provider !== "codex" && <> <button type="button" className="quiet-button" onClick={() => recheck((count) => count + 1)}>Check again</button></>}</p>
    <fieldset disabled={busy || saving}>
      <div className="settings-grid">
        <label>Provider<select value={preset.id} onChange={(event) => pick(event.target.value)}>
          {presets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {preset.id === "custom" ? <label>Server URL<input type="url" required maxLength={2048} placeholder="https://example.com/v1"
          value={choice.baseUrl ?? ""} onChange={(event) => { setKey(""); setChoice({ ...choice, baseUrl: event.target.value || undefined }); }} /></label>
          : choice.provider !== "codex" && <label>Model{models.length
            ? <select required value={choice.model} onChange={(event) => setChoice({ ...choice, model: event.target.value })}>
              {!models.some((model) => model.id === choice.model) && <option value={choice.model} disabled>Choose a model</option>}
              {models.map((model) => <option key={model.id} value={model.id}>{model.name ?? model.id}{model.isDefault ? " (default)" : ""}</option>)}
            </select>
            : <input required maxLength={160} placeholder={needsKey && credential?.source === "missing" ? "Save the key first" : "Model ID"}
              value={choice.model} onChange={(event) => setChoice({ ...choice, model: event.target.value })} />}</label>}
      </div>
      {preset.id === "custom" && <label className="setup-wide">Model<input required maxLength={160} placeholder="Model ID" value={choice.model}
        onChange={(event) => setChoice({ ...choice, model: event.target.value })} /></label>}
      {preset.hint && <p className="settings-note">{preset.hint}</p>}
    </fieldset>
    {choice.provider === "codex" && <div className="settings-note">
      <p>{codexStep ?? "Runs use your own Codex and its ChatGPT sign-in. OpenDual never sees it."}</p>
      {codexStep && <button type="button" className="button button-line" onClick={() => recheck((count) => count + 1)}>Check again</button>}
    </div>}
    {choice.provider !== "codex" && <>
      {(needsKey || preset.id === "custom") && <form className="key-row" onSubmit={(event) => void saveKey(event)}>
        <input type="password" aria-label="API key" autoComplete="off" maxLength={4096} disabled={!credential?.available || saving}
          placeholder={credential?.source === "stored" ? "Key saved. Paste a new one to replace it" : credential?.source === "environment" ? "Using a key from the environment" : "Paste your API key"}
          value={key} onChange={(event) => setKey(event.target.value)} />
        <button type="submit" className="button button-line" disabled={!key.trim() || saving || !addressed}>{saving ? "Saving" : "Save key"}</button>
      </form>}
      {preset.keys && credential?.source === "missing" && <p className="settings-note">Create a key at {preset.keys}. It is encrypted on this computer and sent only to {preset.name}.</p>}
      {credential && !credential.available && <p className="inline-error">Secure storage is unavailable on this device.</p>}
      <div className="test-row">
        <button type="button" className="button button-line" disabled={!choice.model.trim() || check?.testing || saving || !addressed} onClick={() => void test()}>Test connection</button>
        {check && <p role="status" className={check.ok || check.testing ? "key-state" : "inline-error"}>{check.text}{check.next && <><br />{check.next}</>}</p>}
      </div>
    </>}
    <div className="setup-actions">
      <button type="button" className="quiet-button" onClick={back}>Back</button>
      {/* Offline, or no key yet: setup must not trap anyone, and Settings → Status is the way back. */}
      <button type="button" className="quiet-button setup-later" disabled={busy} onClick={later}>Set up the model later</button>
      <button type="button" className="button button-green" disabled={!ready || busy}
        onClick={() => save({ provider: choice.provider, model: choice.model.trim(), baseUrl: choice.baseUrl, fastModel: undefined })}>Continue</button>
    </div>
  </section>;
}
