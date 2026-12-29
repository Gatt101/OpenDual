import { useEffect, useRef, useState } from "react";
import { SkeletonRows } from "./skeleton.tsx";
import { X } from "lucide-react";
import { mascotFor, type Conversation, type CounterpartProfile, type CounterpartTemplate, type CreateCounterpart, type Dual, type Settings } from "@opendual/protocol";
import { AbilityPicker, appSlug, type Grants } from "./abilities.tsx";
import { appName } from "./app-name.ts";
import { colorKey } from "@opendual/conversation";
import { lines, PersonaFields, type Persona } from "./persona.tsx";
import { FolderPicker } from "./folder.tsx";
import { modelOf } from "./profile-panel.tsx";
import type { DesktopApi, FolderStatus } from "../shared/bridge.ts";
import { errorText } from "../shared/model-setup.ts";

type Step = "role" | "identity" | "access" | "review";
const steps: Step[] = ["role", "identity", "access", "review"];

export interface Draft extends Persona, Grants {
  template?: CounterpartTemplate;
}

/** What the host gets. */
export function creationInput(id: string, draft: Draft, folder: string | null): CreateCounterpart | undefined {
  const { template } = draft;
  if (!template || !draft.name.trim() || !lines(draft.responsibilities).length) return undefined;
  // Left out, the host uses the template's own. So what the owner cleared is sent empty, but only to a host that knows
  // playbooks: an older one refuses it.
  const typed = (text: string) => text.trim() || template.playbook ? text.trim() : undefined;
  const style = typed(draft.style);
  const playbook = typed(draft.playbook);
  // Left out too when it is what the host picks by itself: one from before mascots refuses them.
  const usual = JSON.stringify(draft.avatar) === JSON.stringify(mascotFor({ id, templateId: template.id }));
  return {
    id, templateId: template.id, templateVersion: template.version,
    name: draft.name.trim(), role: template.id === "custom" ? draft.name.trim() : template.role, ...(style !== undefined && { style }),
    responsibilities: lines(draft.responsibilities),
    model: { kind: "inherit" },
    color: draft.color, ...(!usual && { avatar: draft.avatar }), ...(playbook !== undefined && { playbook }), ...(draft.areaId && { areaId: draft.areaId }),
    workspace: folder && draft.access !== "none" ? { root: folder, access: draft.access } : null,
    ...(draft.web && { web: true }), ...(draft.apps.length > 0 && { apps: draft.apps }), ...(draft.servers.length > 0 && { servers: draft.servers }),
  };
}

/** Choose a job, name it, grant what it needs, review, then open its first chat with a suggested task. */
export function CounterpartWizard({ api, dual, area, dismiss, finish }: {
  api: DesktopApi;
  dual?: Dual | null;
  /** The area it starts in. */
  area?: string;
  dismiss: () => void;
  finish: (conversation: Conversation, firstTask: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // One id for every attempt, so a retry after a lost response finds the same counterpart.
  const [id] = useState(() => crypto.randomUUID());
  const [templates, setTemplates] = useState<CounterpartTemplate[]>();
  const [settings, setSettings] = useState<Settings>();
  const [status, setStatus] = useState<FolderStatus>();
  const folder = status?.path ?? null;
  const [profiles, setProfiles] = useState<CounterpartProfile[]>([]);
  const [step, setStep] = useState<Step>("role");
  const [draft, setDraft] = useState<Draft>({
    name: "", style: "", responsibilities: "", playbook: "", areaId: dual?.areas.find(({ id }) => id === area)?.id ?? null, access: "none", web: false, apps: [], servers: [],
    color: "amber", avatar: mascotFor({ id }),
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    void api.counterparts().then((items) => { if (active) setProfiles(items); }).catch(() => {}); // only names who else shares an app
    void Promise.all([api.templates(), api.settings(), api.workspace()]).then(([items, saved, workspace]) => {
      if (!active) return;
      setTemplates(items);
      setSettings(saved);
      setStatus(workspace);
    }).catch((error: unknown) => { if (active) setProblem(errorText(error, "Could not load roles. Close and try again.")); });
    return () => { active = false; };
  }, [api]);

  function choose(template: CounterpartTemplate) {
    setDraft((current) => ({
      ...current, template,
      name: template.id === "custom" ? "" : template.role,
      style: template.id === "custom" ? "" : template.style, playbook: template.playbook ?? "",
      responsibilities: template.responsibilities.join("\n"),
      // A bot that works with files starts able to read and save them, as in setup. The next step shows it and can turn it
      // off. Everything else starts off.
      access: template.id === "custom" || template.suggestedTools.includes("write_file") ? "write" : "none", web: false, apps: [], servers: [],
      avatar: mascotFor({ id, templateId: template.id }),
      color: colorKey({ templateId: template.id }),
    }));
    setStep("identity");
  }

  const input = creationInput(id, draft, folder);
  async function create() {
    if (!input || !draft.template) return;
    setBusy(true);
    setProblem("");
    try {
      const profile = await api.createCounterpart(input);
      const conversation = await api.create(profile.name, profile.id);
      finish(conversation, draft.template.firstTask);
    } catch (error) {
      setProblem(errorText(error, "Could not add the bot."));
    } finally {
      setBusy(false);
    }
  }

  const index = steps.indexOf(step);
  const name = draft.name.trim() || "This bot";
  const next = step === "identity" ? !!draft.name.trim() && lines(draft.responsibilities).length > 0 : true;
  return (
    <dialog ref={dialog} className="settings counterpart-wizard" aria-labelledby="wizard-title" onCancel={dismiss}>
      <header className="settings-heading">
        <h2 id="wizard-title">Add a bot</h2>
        <span className="setup-progress" aria-label={`Step ${index + 1} of 4`}>{index + 1} / 4</span>
        <button type="button" className="icon-button" aria-label="Close" onClick={dismiss}><X aria-hidden="true" /></button>
      </header>
      <div className="settings-body">
        {step === "role" && <fieldset>
          <legend>What should it do?</legend>
          <p className="settings-note">Each bot does one job, with its own chats and memory. It follows your Dual and uses only what you allow.</p>
          {!templates && !problem && <SkeletonRows rows={3} label="Loading templates" />}
          <div className="setup-tasks">
            {templates?.filter(({ id, playbook }) => playbook || id === "custom" || !templates.some((item) => item.playbook)).map((template) => <button type="button" key={template.id} aria-pressed={draft.template?.id === template.id} onClick={() => choose(template)}>
              <strong>{template.id === "custom" ? "Something else" : template.role}</strong>
              <span>{template.id === "custom" ? "Describe the job yourself." : template.description}</span>
            </button>)}
          </div>
        </fieldset>}

        {step === "identity" && <PersonaFields persona={draft} set={(change) => setDraft({ ...draft, ...change })}
          areas={dual?.areas} templateId={draft.template?.id} />}

        {step === "access" && <fieldset>
          <legend>What {name} can use</legend>
          <p className="settings-note">Enabled tools run automatically, including actions that send or change things. You can change these later in its Abilities tab.</p>
          <FolderPicker api={api} folder={status} changed={setStatus} />
          <AbilityPicker api={api} name={name} folder={folder} grants={draft} change={(next) => setDraft((current) => ({ ...current, ...next }))}
            suggested={draft.template?.suggestedApps.map(appSlug)} others={profiles} />
        </fieldset>}

        {step === "review" && <fieldset>
          <legend>Review</legend>
          <dl className="wizard-review">
            <dt>Name</dt><dd>{name}</dd>
            {dual && <><dt>Area</dt><dd>{dual.areas.find(({ id }) => id === draft.areaId)?.name ?? "None"}</dd></>}
            <dt>Handles</dt><dd>{draft.responsibilities.split("\n").filter((line) => line.trim()).join(", ") || "Nothing listed yet"}</dd>
            <dt>Files</dt><dd>{input?.workspace ? `Reads and saves in ${input.workspace.root}` : "No access"}</dd>
            <dt>Web</dt><dd>{draft.web ? "Searches and opens pages" : "No access"}</dd>
            <dt>Apps</dt><dd>{draft.apps.map((item) => `${appName(item.app)}${item.label ? ` (${item.label})` : ""}: available actions`).join(", ") || "None"}</dd>
            {draft.servers.length > 0 && <><dt>MCP servers</dt><dd>{draft.servers.map((item) => item.name).join(", ")}</dd></>}
            <dt>Without asking</dt><dd>It uses everything listed here on its own, including saving, sending and changing things</dd>
            <dt>Memory</dt><dd>Private. Share facts from Settings, Memory.</dd>
            <dt>Model</dt><dd>Your default model, {settings ? modelOf(undefined, settings) : "loading"}</dd>
          </dl>
        </fieldset>}
      </div>
      <footer className="settings-footer">
        {problem && <p role="alert" className="inline-error">{problem}</p>}
        {index > 0 && <button type="button" className="quiet-button" disabled={busy} onClick={() => setStep(steps[index - 1]!)}>Back</button>}
        {step !== "role" && step !== "review" && <button type="button" className="button button-primary" disabled={!next} onClick={() => setStep(steps[index + 1]!)}>Continue</button>}
        {step === "review" && <button type="button" className="button button-primary" disabled={!input || busy} onClick={() => void create()}>
          {busy ? "Creating" : "Create and open chat"}</button>}
      </footer>
    </dialog>
  );
}
