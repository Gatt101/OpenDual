import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { MAX_AREAS, type CounterpartTemplate, type DualState, type ModelOption, type Profession, type Settings } from "@opendual/protocol";
import type { CredentialState, DesktopApi, FolderStatus } from "../shared/bridge.ts";
import { ChatGptConnection, useChatGpt } from "./chatgpt.tsx";
import { ProviderPicker } from "./provider-picker.tsx";
import { checkConnection, errorText, groupOf, isLocal, nameInText, presetOf, presets, webAddress, type Check, type PresetGroup } from "../shared/model-setup.ts";
import { areaChoices, areaProblem, chosenBots, nameArea, planBot, planFor, setupInput, toggleArea, usesFiles, webBots, type Plan, type PlanBot } from "@opendual/conversation";
import { RuleFields, VoiceFields } from "./dual.tsx";
import { FolderPicker } from "./folder.tsx";
import { tasksFor } from "./identity.tsx";
import { SkeletonRows } from "./skeleton.tsx";
import { cityOf, TimeZoneField } from "./time-zone.tsx";
import { TwoCircles } from "./two-circles.tsx";
import { ViewChoice, type View } from "./view.tsx";

type Step = "profile" | "view" | "work" | "areas" | "way" | "team" | "model" | "connect" | "first";
const everyStep: readonly Step[] = ["profile", "view", "work", "areas", "way", "team", "model", "connect", "first"];
const namedSteps: readonly Step[] = ["work", "areas", "way", "team"];
/** What a simpler view leaves out. Its Dual starts without bots of its own, and all of it can be done later. */
const left: Record<View, readonly Step[]> = { easy: ["areas", "way", "team", "connect"], standard: ["areas", "team"], advanced: [] };

/** The steps for this owner. `known`: everything but the Dual was set up before. An old server has no Dual to set up, and one that is set up keeps it. */
export function stepsFor(known: boolean, unnamed: boolean, view: View): Step[] {
  return everyStep.filter((item) => !left[view].includes(item) && (known ? !["profile", "view", "model"].includes(item) : unnamed || !namedSteps.includes(item)));
}
const STEP_KEY = "opendual.setup";
const PLAN_KEY = "opendual.setup.plan";
const LATER_KEY = "opendual.setup.model-later";
/** Each computer this window can use has its own progress: a plan's bots and access belong to one host. */
export const onComputer = (key: string, computer: string | null) => computer ? `${key}.${computer}` : key;
/** Whether setup opens by itself. A server is ready before anyone said who its Dual is; that one can be put off. */
export const opensSetup = (settings: Settings, dual: DualState | null, later: boolean) => !settings.setupDone || (dual?.fresh === true && !later);

const stepNames: Record<Step, string> = {
  profile: "You", view: "View", work: "Your work", areas: "Areas", way: "How you work", team: "Your bots", model: "Model", connect: "Access", first: "First job",
};

function remembered(key: string): Plan | undefined {
  try {
    const plan = JSON.parse(localStorage.getItem(key) ?? "null") as Plan | null;
    return plan && Array.isArray(plan.areas) && Array.isArray(plan.bots) ? plan : undefined;
  } catch { return undefined; }
}
/** Where to pick up. What was chosen is kept on this computer until setup is done. */
export function resumeAt(steps: readonly Step[], settings: Settings, plan: Plan | undefined, saved: string | null): Step {
  if (steps.includes("profile") && !settings.owner) return "profile";
  // The bots are still to be made, so there is nobody to give a first job.
  if (saved === "first" && steps.includes("work")) return plan ? steps[steps.indexOf("first") - 1]! : "work";
  if (steps.includes("view") && (saved === null || saved === "view")) return "view";
  const step = steps.find((item) => item === saved && item !== "profile");
  return step && (plan || step === "model" || step === "connect" || step === "first") ? step : "work";
}
function recall(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; } // starts from the beginning
}
function remember(key: string, value: string | null) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* setup starts over next time */ }
}

/** What to open once setup is done: a message ready to send, to a new bot or to the Dual itself. */
export type AfterSetup = { draft: string; bot?: string } | undefined;

/**
 * First-run setup: who the owner is and what they do, then the bots for each part of their work, then the model and the
 * access those bots need. A host that already has a model, such as a server, is asked only what it does not know yet.
 */
export function Setup({ view, chooseView, api, initial, dual, computer, finish }: { /** How much to show; the simpler, the fewer questions. */ view: View; chooseView: (view: View) => void; api: DesktopApi; initial: Settings; dual: DualState | null | undefined; /** The server in use, or null for this computer. */ computer: string | null; finish: (next: AfterSetup) => void }) {
  const [settings, setSettings] = useState(initial);
  /** Everything but the Dual was set up before: this window can simply be closed. */
  const known = Boolean(initial.setupDone);
  const [unnamed] = useState(() => Boolean(dual && !dual.dual));
  const steps = stepsFor(known, unnamed, view);
  const [keys] = useState(() => ({ step: onComputer(STEP_KEY, computer), plan: onComputer(PLAN_KEY, computer), later: onComputer(LATER_KEY, computer) }));
  const [answers, setPlan] = useState(() => remembered(keys.plan));
  /** Bots nobody was asked about are not made. */
  const plan = answers && !steps.includes("team") ? { ...answers, bots: [] } : answers;
  const [step, setStep] = useState<Step>(() => { const at = resumeAt(steps, initial, plan, recall(keys.step)); return steps.includes(at) ? at : steps[initial.owner ? 1 : 0]!; });
  /** The furthest step seen, so going back does not put the Dual to sleep. */
  const [reached, setReached] = useState(() => steps.indexOf(step));
  const [modelSkipped, setModelSkipped] = useState(() => recall(keys.later) !== null);
  const main = useRef<HTMLElement>(null);
  const shown = useRef(step);
  /** The name and time zone as they are typed, for the circles. */
  const [owner, setOwner] = useState<Settings["owner"]>();
  const [folder, setFolder] = useState<FolderStatus>();
  const [professions, setProfessions] = useState<Profession[]>();
  const [jobs, setJobs] = useState<CounterpartTemplate[]>([]);
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  /** Why the suggestions are not there. It outlives a change of step, unlike `problem`, because later steps need them too. */
  const [missing, setMissing] = useState("");
  /** An area typed but not added yet. */
  const [own, setOwn] = useState("");
  const planned = steps.includes("work");

  useEffect(() => {
    let current = true;
    void api.workspace().then((value) => { if (current) setFolder(value); }, () => {});
    return () => { current = false; };
  }, [api]);
  useEffect(() => {
    if (!planned) return;
    let current = true;
    void Promise.all([api.professions(), api.templates()]).then(([lines, templates]) => {
      if (!current) return;
      setProfessions(lines);
      setJobs(templates);
    }).catch((error: unknown) => { if (current) setMissing(errorText(error, "Could not load the suggestions.")); });
    return () => { current = false; };
  }, [api, planned, attempt]);
  useEffect(() => { remember(keys.plan, answers ? JSON.stringify(answers) : null); }, [answers, keys]);

  // The button that was pressed is gone, so a new step takes the focus and is read out. The first one focuses its field.
  useEffect(() => {
    if (shown.current !== step) main.current?.querySelector<HTMLElement>("h1")?.focus();
    shown.current = step;
  }, [step]);

  function skipModel(skipped: boolean) {
    setModelSkipped(skipped);
    remember(keys.later, skipped ? "1" : null);
  }
  function go(next: Step) { remember(keys.step, next); setProblem(""); setStep(next); setReached((most) => Math.max(most, steps.indexOf(next))); }
  const index = steps.indexOf(step);
  const forward = () => go(steps[index + 1]!);
  /** The Dual is made before its first job, whichever step comes right before that. */
  const next = () => steps[index + 1] === "first" ? void create() : forward();
  const back = index > 0 ? () => go(steps[index - 1]!) : undefined;
  const change = (next: Partial<Plan>) => setPlan((current) => current && { ...current, ...next });
  async function save(change: Partial<Settings>) {
    setBusy(true);
    setProblem("");
    try {
      const saved = await api.saveSettings({ ...settings, ...change });
      setSettings(saved);
      return saved;
    } catch (error) {
      setProblem(errorText(error, "Could not save."));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  async function saveProfile(owner: NonNullable<Settings["owner"]>, about: string | undefined) {
    if (!await save({ owner })) return;
    try {
      if (about !== undefined) await api.saveOwnerProfile(about);
      forward();
    } catch (error) {
      setProblem(errorText(error, "Could not save what you are working on."));
    }
  }
  /** Creates the Dual and its bots. Asking again after a lost answer finds what the first one made. */
  async function create() {
    if (!plan || !planned) return forward(); // it was made before the app was last closed
    setBusy(true);
    setProblem("");
    try {
      await api.setUpDual(setupInput(plan, folder?.path ?? null, jobs));
      forward();
    } catch (error) {
      // An earlier try may have worked with other choices. That Dual stands, and is changed in its own places.
      if ((await api.dual().catch(() => null))?.dual) {
        setPlan(undefined);
        setNotice("Your Dual was already set up. Check it beside Your Dual in the sidebar, and what each bot may use in its Abilities.");
        return forward();
      }
      setProblem(errorText(error, "Could not create your bots."));
    } finally {
      setBusy(false);
    }
  }
  function leave(next: AfterSetup) {
    for (const key of Object.values(keys)) remember(key, null);
    finish(next);
  }
  async function done(next: AfterSetup) {
    if (known || await save({ setupDone: true })) leave(next);
  }

  const person = owner ?? settings.owner;
  const name = settings.owner?.name;
  const job = (id: string) => jobs.find((template) => template.id === id);
  const team = plan ? chosenBots(plan) : [];
  const uses = (bot: PlanBot, tool: string) => job(bot.job)?.suggestedTools.includes(tool) ?? false;
  const filing = team.filter((bot) => usesFiles(jobs, bot.job));
  const web = plan ? webBots(plan, jobs) : { bots: [], on: false };
  const namesOf = (bots: PlanBot[]) => new Intl.ListFormat("en").format([...new Set(bots.map((bot) => job(bot.job)?.role ?? "your bot"))]);
  const wrongAreas = plan ? areaProblem(plan.areas) : "";
  const wanted = [...new Set(team.flatMap((bot) => job(bot.job)?.suggestedApps ?? []))];
  const heading = (text: string) => <h1 id="setup-title" tabIndex={-1} aria-describedby="setup-step">{text}</h1>;
  const actions = (next: ReactNode) => <div className="setup-actions">{back ? <button type="button" className="quiet-button" disabled={busy} onClick={back}>Back</button> : <span />}{next}</div>;
  const proceed = (disabled = false) => <button type="button" className="button button-primary" disabled={disabled || busy} onClick={next}>Continue</button>;
  return (
    <div className="setup">
      <main className="setup-main" ref={main}>
        <header className="setup-top">
          <p id="setup-step">Step {index + 1} of {steps.length}<span aria-hidden="true"> · </span><span>{stepNames[step]}</span></p>
        </header>
        {step === "profile" && <Profile api={api} settings={settings} busy={busy} typed={setOwner} save={(owner, about) => void saveProfile(owner, about)} />}

        {step === "view" && <section aria-labelledby="setup-title">
          {heading("How much do you want to see?")}
          <p>You can change this at any time in Settings.</p>
          <ViewChoice view={view} choose={(to) => { chooseView(to); setReached(index); }} />
          {actions(<button type="button" className="button button-primary" onClick={() => { chooseView(view); forward(); }}>Continue</button>)}
        </section>}

        {step === "work" && <section aria-labelledby="setup-title">
          {heading(`${name ? `${name}, what` : "What"} do you do?`)}
          <p>Your Dual takes on your line of work.{steps.includes("team") && " Its bots then share your standards and do one job each."}</p>
          {!professions && !missing && <SkeletonRows rows={4} label="Loading suggestions" />}
          <div className="setup-kinds">
            {professions?.map((item) => <label key={item.id}>
              <input type="radio" name="profession" checked={plan?.profession === item.id} onChange={() => setPlan((current) => planFor(item, () => crypto.randomUUID(), current))} />
              <span><strong>{item.title}</strong><span>{item.description}</span></span>
            </label>)}
          </div>
          {plan && <div className="settings-grid setup-title-field"><label>What you call it<input maxLength={80} placeholder="Architect, teacher, consultant…" value={plan.title} onChange={(event) => change({ title: event.target.value })} /></label></div>}
          <div className="setup-actions">
            {back ? <button type="button" className="quiet-button" onClick={back}>Back</button> : <span />}
            {known && <button type="button" className="quiet-button setup-later" onClick={() => leave(undefined)}>Not now</button>}
            {proceed(!plan?.title.trim())}
          </div>
        </section>}

        {step === "areas" && plan && <section aria-labelledby="setup-title">
          {heading("What fills your week?")}
          <p>Pick the kinds of work you want help with. Each one gets its own bots, and you choose those next.</p>
          {professions ? <AreaPicker professions={professions} jobs={jobs} plan={plan} change={change} own={own} setOwn={setOwn} /> : !missing && <SkeletonRows rows={4} label="Loading suggestions" />}
          {wrongAreas && !own.trim() && <p className="inline-error" role="alert">{wrongAreas}</p>}
          {actions(<button type="button" className="button button-primary" disabled={!professions || (Boolean(wrongAreas) && !own.trim())} onClick={() => {
            // Typed, but Add was not pressed: it still counts.
            if (professions && own.trim() && plan.areas.length < MAX_AREAS) change(nameArea(professions, plan, own, () => crypto.randomUUID()));
            setOwn("");
            forward();
          }}>Continue</button>)}
        </section>}

        {step === "way" && plan && <section aria-labelledby="setup-title">
          {heading("How do you like work done?")}
          <p>You say it once.{steps.includes("team") && " Every bot works this way."}</p>
          <VoiceFields voice={plan.voice} change={(voice) => change({ voice })} />
          <RuleFields standards={plan.standards} never={plan.never} change={change} />
          {actions(proceed())}
        </section>}

        {step === "team" && plan && <section aria-labelledby="setup-title">
          {heading("Who should help you?")}
          <p>Start with a few. You can add more at any time.</p>
          <TeamFields plan={plan} jobs={jobs} change={(bots) => change({ bots })} />
          {actions(proceed())}
        </section>}

        {step === "model" && <Model name={name} server={computer !== null} api={api} settings={settings} saving={busy} back={() => back?.()}
          later={() => { skipModel(true); next(); }}
          save={(change) => void save(change).then((saved) => { if (saved) { skipModel(false); next(); } })} />}

        {step === "connect" && <section aria-labelledby="setup-title">
          {heading(team.length ? "Where do they work?" : "Where does it work?")}
          <p>Choose a project or a folder of documents. File tools stay inside it, and what a bot reads goes to the model you chose.</p>
          <FolderPicker api={api} folder={folder} changed={setFolder} />
          {planned && filing.length > 0 && <p className="setup-grant"><strong>{namesOf(filing)}</strong> can read and save files in this folder without asking each time. You can turn that off for any bot in its Abilities.</p>}
          {planned && web.bots.length > 0 && plan && <label className="setup-grant setup-grant-choice">
            <input type="checkbox" checked={web.on}
              onChange={(event) => change({ bots: plan.bots.map((bot) => uses(bot, "web_fetch") ? { ...bot, web: event.target.checked } : bot) })} />
            <span>Let <strong>{namesOf(web.bots)}</strong> use the web without asking each time</span>
          </label>}
          {wanted.length > 0 && <p className="settings-note">Your bots also work well with {new Intl.ListFormat("en", { type: "disjunction" }).format(wanted.slice(0, 5))}. Connect apps later in Settings, then turn them on in a bot's Abilities.</p>}
          {actions(<button type="button" className="button button-primary" disabled={busy || !folder || (planned && !jobs.length)} onClick={() => void create()}>
            {busy ? "Creating…" : planned ? team.length ? `Create ${team.length === 1 ? "my bot" : `my ${team.length} bots`}` : "Create my Dual" : "Continue"}</button>)}
        </section>}

        {step === "first" && <section aria-labelledby="setup-title">
          {heading(planned ? "Ready. What's the first job?" : "Meet your Dual. What should it do first?")}
          {notice && <p role="status">{notice}</p>}
          <p>Pick one and it goes in the message box for you to read and send.</p>
          <div className="setup-tasks">
            {team.length ? team.map((bot) => <button type="button" key={bot.id} disabled={busy} onClick={() => void done({ bot: bot.id, draft: job(bot.job)?.firstTask ?? "" })}>
              <strong>{job(bot.job)?.role ?? "Your bot"}</strong><span>{job(bot.job)?.firstTask}</span>
            </button>) : tasksFor(folder?.own === false).map(({ icon: Icon, label, text }) => <button type="button" key={label} disabled={busy} onClick={() => void done({ draft: text })}>
              <Icon aria-hidden="true" /><strong>{label}</strong><span>{text}</span>
            </button>)}
          </div>
          <div className="setup-actions">
            <span />
            <button type="button" className="button button-line" disabled={busy} onClick={() => void done(undefined)}>Skip and start</button>
          </div>
        </section>}
        {problem && <p className="inline-error" role="alert">{problem}</p>}
        {missing && ["work", "areas", "team", "connect"].includes(step) && <><p className="inline-error" role="alert">{missing}</p>
          <button type="button" className="button button-line setup-retry" onClick={() => { setMissing(""); retry((count) => count + 1); }}>Try again</button></>}
      </main>
      <aside className="setup-side">
        <TwoCircles step={Math.round(index * 3 / Math.max(1, steps.length - 1))} name={person?.name.trim() ?? ""} place={person ? cityOf(person.timeZone) : ""} title={plan?.title.trim()}
          model={known || (reached > steps.indexOf("model") && !modelSkipped) ? presetOf(settings).name.replace(/ \(.*/, "") : undefined}
          folder={steps.includes("connect") && reached >= steps.indexOf("connect") && folder?.own === false ? folder.path?.split(/[\\/]/).at(-1) : undefined} />
        <p className="setup-line">{step === "first" && "One human. Two presences."}</p>
        <p className="setup-private">No account and no sign-up. Your chats, notes and memory are kept on the computer OpenDual runs on. Only what a task needs goes to the model you choose.</p>
      </aside>
    </div>
  );
}

/** The bots for each area, to tick, and any other job to add. */
export function TeamFields({ plan, jobs, change }: { plan: Plan; jobs: CounterpartTemplate[]; change: (bots: PlanBot[]) => void }) {
  const offered = jobs.filter(({ playbook }) => playbook);
  return <>{plan.areas.map((area) => {
    const mine = plan.bots.filter(({ areaId }) => areaId === area.id);
    const others = offered.filter(({ id }) => !mine.some(({ job }) => job === id));
    return <fieldset className="team-area" key={area.id}>
      <legend>{area.name}</legend>
      {!mine.length && <p className="settings-note">No bots here yet. Add one, or leave it for later.</p>}
      {mine.map((bot) => {
        const template = jobs.find(({ id }) => id === bot.job);
        return template && <label className="team-bot" key={bot.id}>
          <input type="checkbox" checked={bot.on} onChange={() => change(plan.bots.map((item) => item.id === bot.id ? { ...item, on: !item.on } : item))} />
          <span><strong>{template.role}</strong><span>{template.description}</span></span>
        </label>;
      })}
      {others.length > 0 && <select aria-label={`Add another bot to ${area.name}`} value="" onChange={(event) => {
        change([...plan.bots, planBot(crypto.randomUUID(), event.target.value, area.id)]);
      }}><option value="">{mine.length ? "Add another bot" : "Add a bot"}</option>{others.map(({ id, role }) => <option key={id} value={id}>{role}</option>)}</select>}
    </fieldset>;
  })}</>;
}

/** Kinds of work to tick, each with the bots it suggests, and a box for one that is not listed. */
export function AreaPicker({ professions, jobs, plan, change, own, setOwn }: {
  professions: readonly Profession[]; jobs: CounterpartTemplate[]; plan: Plan; change: (next: Partial<Plan>) => void; own: string; setOwn: (name: string) => void;
}) {
  const newId = () => crypto.randomUUID();
  const full = plan.areas.length >= MAX_AREAS;
  function add(event: FormEvent) {
    event.preventDefault();
    if (!own.trim() || full) return;
    change(nameArea(professions, plan, own, newId));
    setOwn("");
  }
  return <>
    <div className="area-picks">
      {areaChoices(professions, plan).map((choice) => <label key={choice.name.toLowerCase()}>
        <input type="checkbox" checked={Boolean(choice.id)} disabled={full && !choice.id} onChange={() => change(toggleArea(plan, choice, newId))} />
        <span><strong>{choice.name}</strong><span>{choice.jobs.map((id) => jobs.find((job) => job.id === id)?.role).filter(Boolean).join(", ") || "You choose its bots next"}</span></span>
      </label>)}
    </div>
    <form className="area-own" onSubmit={add}>
      <input aria-label="Another kind of work" maxLength={80} placeholder="Something else, such as Hiring or Teaching" value={own} disabled={full} onChange={(event) => setOwn(event.target.value)} />
      <button type="submit" className="button button-line" disabled={full || !own.trim()}><Plus aria-hidden="true" />Add</button>
    </form>
    {full && <p className="settings-note">That's the most areas one Dual can have. Untick one to add another.</p>}
  </>;
}

function Profile({ api, settings, busy, typed, save }: {
  api: DesktopApi; settings: Settings; busy: boolean; typed: (owner: NonNullable<Settings["owner"]>) => void;
  /** `about` is left out when it was not changed. */
  save: (owner: NonNullable<Settings["owner"]>, about: string | undefined) => void;
}) {
  const [name, setName] = useState(settings.owner?.name ?? "");
  const [timeZone, setTimeZone] = useState(settings.owner?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  /** The notes every bot reads (Settings, About you). They stay locked if the saved ones could not be read. */
  const [about, setAbout] = useState<{ text: string; saved: string }>();
  useEffect(() => {
    let current = true;
    void api.ownerProfile().then((text) => { if (current) setAbout({ text, saved: text }); }, () => {});
    return () => { current = false; };
  }, [api]);
  return <form aria-labelledby="setup-title" onSubmit={(event) => {
    event.preventDefault();
    save({ name: name.trim(), timeZone }, about && about.text !== about.saved ? about.text : undefined);
  }}>
    <h1 id="setup-title" tabIndex={-1} aria-describedby="setup-step">First, who are you?</h1>
    <p>OpenDual is your counterpart at work. First you, then what it should take on for you.</p>
    <fieldset disabled={busy}>
      <div className="settings-grid wizard-grid">
        <label>Your name<input required autoFocus={!settings.owner} maxLength={80} autoComplete="name" value={name} onChange={(event) => { setName(event.target.value); typed({ name: event.target.value, timeZone }); }} /></label>
        <TimeZoneField value={timeZone} change={(zone) => { setTimeZone(zone); typed({ name, timeZone: zone }); }} disabled={busy} />
        <label className="wizard-wide">What are you working on? (optional)
          <textarea rows={4} maxLength={4000} disabled={!about} value={about?.text ?? ""} onChange={(event) => setAbout((current) => current && { ...current, text: event.target.value })}
            placeholder={"I lead payments at a small company. Five of us ship every Thursday.\nPriya looks after design, and Sam approves releases."} /></label>
      </div>
      <p className="settings-note">Every bot reads this, so you don't have to explain it twice. Change it any time in Settings, About you.</p>
    </fieldset>
    <div className="setup-actions"><span /><button type="submit" className="button button-primary" disabled={busy || !name.trim()}>Continue</button></div>
  </form>;
}

const kinds: { id: PresetGroup; name: string; detail: string }[] = [
  { id: "subscription", name: "ChatGPT subscription", detail: "Sign in with the plan you already have. No key needed." },
  { id: "key", name: "An API key", detail: "From Anthropic, OpenAI, Google and others. You pay them for what you use. Everything in OpenDual works." },
  { id: "local", name: "A model on this computer", detail: "With Ollama or LM Studio. Free, and your chats stay here. Needs a capable machine." },
];
const modelOn = (there: string): typeof kinds[number] => ({ id: "local", name: `A model on ${there}`, detail: "With Ollama or LM Studio, installed there. Free, and your chats stay on it. Needs a capable machine." });

function Model({ name, server, api, settings, saving, back, later, save }: {
  name?: string; /** OpenDual runs on a server, not here. */ server: boolean; api: DesktopApi; settings: Settings; saving: boolean; back: () => void; later: () => void;
  save: (change: Partial<Settings>) => void;
}) {
  const [choice, setChoice] = useState(() => ({ provider: settings.provider, baseUrl: settings.baseUrl, model: settings.model }));
  /** Where OpenDual runs, when it is not here. */
  const there = api.onDesktop ? "your computer" : "your server";
  // A custom server with no address yet would read as OpenAI, so it is remembered apart from the address.
  const [custom, setCustom] = useState(() => presetOf(settings).id === "custom");
  const preset = custom ? presets.at(-1)! : presetOf(choice);
  const kind = groupOf(preset);
  const chatGpt = useChatGpt(api);
  const [credential, setCredential] = useState<CredentialState>();
  const [key, setKey] = useState("");
  const [models, setModels] = useState<ModelOption[]>([]);
  const [check, setCheck] = useState<Check>();
  const [connecting, setConnecting] = useState(false);
  const busy = saving || connecting;
  const addressed = !custom || webAddress(choice.baseUrl);
  const keyed = (credential?.source ?? "missing") !== "missing";

  useEffect(() => {
    let current = true;
    setCredential(undefined);
    // Without an address, a custom server's key would be looked up (and saved) for OpenAI.
    if (choice.provider === "codex" || !addressed) return;
    void api.credential(choice.provider, choice.baseUrl).then((value) => { if (current) setCredential(value); }, () => {});
    return () => { current = false; };
  }, [api, choice.provider, choice.baseUrl, addressed]);
  useEffect(() => {
    let current = true;
    setModels([]);
    // The list needs a key, except from local servers.
    if (choice.provider === "codex" || (!isLocal(choice.baseUrl) && !keyed)) return;
    void api.models(choice.provider, choice.baseUrl).then((list) => { if (current) setModels(list); }, () => {});
    return () => { current = false; };
  }, [api, choice.provider, choice.baseUrl, keyed]);

  function change(next: Partial<typeof choice>) { setCheck(undefined); setChoice((current) => ({ ...current, ...next })); }
  function pick(id: string) {
    const next = presets.find((item) => item.id === id)!;
    setCustom(next.id === "custom");
    setKey(""); // a key typed for one server is never saved for another
    change({ provider: next.provider, baseUrl: next.baseUrl, model: next.provider === "codex" ? "default" : "" });
  }

  const needsKey = kind === "key" && !custom;
  const ready = kind === "subscription" ? Boolean(chatGpt.status?.signedIn) : addressed && (!needsKey || keyed || Boolean(key.trim()));

  /** One button: save the key if one was typed, ask the provider for its models, and go on once the chosen one is there. */
  // ponytail: a provider that lists models without checking the key lets a wrong key through until the first message.
  async function connect(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    const { provider, baseUrl } = choice;
    const model = choice.model.trim();
    if (provider === "codex") return save({ provider, model: model || "default", baseUrl: undefined, fastModel: undefined });
    setConnecting(true);
    setCheck(undefined);
    try {
      if (key.trim()) {
        setCredential(await api.saveKey(provider, key.trim(), baseUrl));
        setKey("");
      }
      const list = await api.models(provider, baseUrl);
      setModels(list);
      if (!model) {
        const standard = list.find((item) => item.isDefault);
        if (standard) setChoice((current) => ({ ...current, model: standard.id }));
        setCheck({ ok: true, text: `Connected to ${nameInText(preset)}.`, next: standard ? "Continue with this model, or choose another." : "Now choose a model." });
        return;
      }
      const result = checkConnection({ provider, baseUrl, model }, { models: list });
      setCheck(result);
      if (result.ok) save({ provider, model, baseUrl, fastModel: undefined });
    } catch (error) {
      setCheck(checkConnection({ provider, baseUrl, model }, { error: errorText(error, "Could not reach the provider.") }));
    } finally {
      setConnecting(false);
    }
  }

  return <form aria-labelledby="setup-title" onSubmit={(event) => void connect(event)}>
    <h1 id="setup-title" tabIndex={-1} aria-describedby="setup-step">{name && `Hi ${name}. `}Give your Dual a mind.</h1>
    <p>It thinks with a model you choose. Nothing comes built in, so use one you already have.</p>
    <fieldset disabled={busy}>
      <legend className="sr-only">Where the model comes from</legend>
      <div className="setup-kinds">
        {kinds.map((item) => server && item.id === "local" ? modelOn(there) : item).map(({ id, name, detail }) => <label key={id} onClick={(event) => { if (id === "subscription" && event.detail > 0 && !busy) chatGpt.choose(); }}>
          <input type="radio" name="kind" checked={kind === id} onChange={() => pick(id === "subscription" ? "codex" : id === "local" ? "ollama" : "anthropic")} />
          <span><strong>{name}</strong><span>{detail}</span>
            {id === "subscription" && chatGpt.status?.signedIn && <em>Connected</em>}</span>
        </label>)}
      </div>
      {kind === "subscription" && <ChatGptConnection api={api} chatGpt={chatGpt} server={server ? there : undefined} />}
      {kind !== "subscription" && <ProviderPicker value={preset.id} pick={pick} only={kind} />}
      {kind !== "subscription" && <div className="settings-grid">
        {custom && <label>Server URL<input type="url" required maxLength={2048} placeholder="https://example.com/v1"
          value={choice.baseUrl ?? ""} onChange={(event) => { setKey(""); change({ baseUrl: event.target.value || undefined }); }} /></label>}
        {kind === "key" && <label>API key{custom ? " (if it needs one)" : ""}<input type="password" autoComplete="off" maxLength={4096} disabled={!credential?.available}
          placeholder={credential?.source === "stored" ? "Saved. Paste a new one to replace it" : credential?.source === "environment" ? "Using a key from the environment" : "Paste your key"}
          value={key} onChange={(event) => { setCheck(undefined); setKey(event.target.value); }} /></label>}
        {(kind === "local" || keyed || custom) && <label>Model{models.length
          ? <select value={choice.model} onChange={(event) => change({ model: event.target.value })}>
            {!models.some((model) => model.id === choice.model) && <option value={choice.model}>{choice.model || "Choose a model"}</option>}
            {models.map((model) => <option key={model.id} value={model.id}>{model.name ?? model.id}{model.isDefault ? " (default)" : ""}</option>)}
          </select>
          : <input maxLength={160} placeholder="Listed once connected" value={choice.model} onChange={(event) => change({ model: event.target.value })} />}</label>}
      </div>}
      {needsKey && preset.keys && !keyed && <p className="settings-note">Create a key at{" "}
        <button type="button" className="link-button" onClick={() => void api.openLink(preset.keys!).catch(() => {})}>{new URL(preset.keys).hostname}</button>.
        It is {server ? `kept on ${there}, where only OpenDual can read it,` : "encrypted on this computer"} and sent only to {preset.name}.</p>}
      {kind === "key" && preset.hint && <p className="settings-note">{preset.hint}</p>}
      {kind === "local" && <p className="settings-note">Open {preset.name} and download a model in it first.</p>}
      {kind === "key" && credential && !credential.available && <p className="inline-error">Secure storage is unavailable on this device, so a key can't be saved.</p>}
    </fieldset>
    <p role="status" className={check && !check.ok ? "inline-error" : "key-state"}>{connecting ? "Connecting…" : check && <>{check.text}{check.next && <><br />{check.next}</>}</>}</p>
    <div className="setup-actions">
      <button type="button" className="quiet-button" disabled={busy} onClick={back}>Back</button>
      {/* Offline, or no key yet: setup must not trap anyone, and Settings is the way back. */}
      <button type="button" className="quiet-button setup-later" disabled={busy} onClick={later}>Do this later</button>
      <button type="submit" className="button button-primary" disabled={!ready || busy}>{kind === "subscription" || (choice.model.trim() && !key.trim()) ? "Continue" : "Connect"}</button>
    </div>
  </form>;
}
