import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Plus, Search } from "lucide-react";
import { DEFAULT_COUNTERPART_ID, serviceOf, type ConfiguredModel, type Conversation, type CounterpartProfile, type ModelOption, type ModelService, type Settings } from "@opendual/protocol";
import type { DesktopApi } from "../shared/bridge.ts";
import { errorText, presetOf } from "../shared/model-setup.ts";
import { Logo } from "./logo.tsx";
import { modelOf } from "./profile-panel.tsx";

/** Include an existing selection even if its service does not list it. Services go by their preset's id. */
export function modelChoices(models: ModelOption[], service: string, selectedService: string, selectedId: string, query: string): ModelOption[] {
  const options = [...models];
  if (service === "codex" && !options.some((item) => item.id === "default")) options.unshift({ id: "default", name: "Automatic" });
  if (service === selectedService && selectedId && !options.some((item) => item.id === selectedId)) options.unshift({ id: selectedId });
  return options.filter((item) => `${item.name ?? ""} ${item.id}`.toLowerCase().includes(query.toLowerCase().trim()));
}

/** Whether an id only repeats the name, as "gpt-6.2-sol" does for "GPT-6.2-Sol". */
export const sameWords = (name: string, id: string) => plain(name) === plain(id);
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** What a server from before chats could choose a service takes: a provider, without an address. */
function providersOnly(settings: Settings): ModelService[] {
  const compatible = settings.provider === "openai-compatible" ? presetOf(settings) : presetOf({ provider: "openai-compatible" });
  return [
    { id: "anthropic", name: "Anthropic", provider: "anthropic" }, { id: compatible.id, name: compatible.name, provider: "openai-compatible" },
    { id: "codex", name: "ChatGPT subscription", provider: "codex" },
  ];
}

/** The service that answers in a chat: the one chosen for it, else its bot's own, else the one in Settings. */
export const serviceIn = (profile: CounterpartProfile, model: ConfiguredModel | undefined, settings: Settings) =>
  presetOf(serviceOf(model ?? (profile.model.kind === "configured" ? profile.model : undefined), settings));

/** Provider and model choices attached to the composer. Selection applies to this chat by default. */
export function ModelPicker({ api, profile, chat, settings, working, savedChat, savedProfile, reload, openSettings, pendingModel, savedPending }: {
  api: DesktopApi;
  profile: CounterpartProfile;
  chat: Conversation | undefined;
  settings: Settings;
  working: boolean;
  savedChat: (chat: Conversation) => void;
  savedProfile: (profile: CounterpartProfile) => void;
  reload: () => void;
  openSettings: () => void;
  pendingModel?: ConfiguredModel | undefined;
  savedPending: (model: ConfiguredModel | null) => void;
}) {
  const own = profile.model.kind === "configured" ? profile.model : undefined;
  const selected = pendingModel ?? chat?.model ?? own;
  const selectedService = serviceIn(profile, pendingModel ?? chat?.model, settings);
  const [open, setOpen] = useState(false);
  const [services, setServices] = useState<ModelService[]>();
  const [service, setService] = useState(selectedService.id);
  const [scope, setScope] = useState<"chat" | "counterpart">("chat");
  const [query, setQuery] = useState("");
  const [models, setModels] = useState<ModelOption[]>([]);
  const [listing, setListing] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const shown = services?.find(({ id }) => id === service);

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); root.current?.querySelector<HTMLButtonElement>(".composer-model")?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let current = true;
    void api.modelServices().then((items) => { if (current) setServices(items ?? providersOnly(settings)); })
      .catch((error: unknown) => { if (current) setProblem(errorText(error, "Could not load your model services.")); });
    return () => { current = false; };
  }, [open, api, settings]);

  useEffect(() => {
    if (!open || !services) return;
    let current = true;
    setModels([]);
    setListing(shown ? "Loading models…" : `${selectedService.name} is no longer set up. Choose another service.`);
    if (shown) void api.models(shown.provider, shown.baseUrl ?? (shown.provider === settings.provider ? settings.baseUrl : undefined)).then((items) => {
      if (current) { setModels(items); setListing(""); }
    }).catch(() => { if (current) setListing("Could not load models. Check the provider connection in Settings."); });
    return () => { current = false; };
    // `shown` follows from these two.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [open, api, services, service]);

  async function save(model: ConfiguredModel | null) {
    setBusy(true);
    setProblem("");
    try {
      if (scope === "chat" && chat) savedChat(await api.setChatModel(chat.id, model));
      else if (scope === "chat") savedPending(model);
      else savedProfile(await api.updateCounterpart(profile.id, { revision: profile.revision, model: model ?? { kind: "inherit" } }));
      setOpen(false);
    } catch (error) {
      setProblem(errorText(error, "Could not change the model."));
      reload();
    } finally { setBusy(false); }
  }

  const scopeModel = scope === "counterpart" ? own : selected;
  const scopeService = presetOf(serviceOf(scopeModel, settings)).id;
  const scopeId = scopeModel?.modelId ?? settings.model;
  const visible = modelChoices(models, service, scopeService, scopeId, query);
  const currentOverride = scope === "chat" ? pendingModel ?? chat?.model : own;
  const modelName = pendingModel?.modelId ?? modelOf(profile, settings, chat);
  return <div className="composer-model-picker" ref={root}>
    <button type="button" className="composer-model" aria-label="Choose provider and model" title={`${selectedService.name} · ${modelName}`} aria-expanded={open}
      onClick={() => { if (!open) { setService(selectedService.id); setQuery(""); setProblem(""); } setOpen(!open); }}>
      <span>{modelName}</span><ChevronDown aria-hidden="true" />
    </button>
    {open && <div className="model-menu" role="group" aria-label="Choose provider and model">
      <label className="model-search"><Search aria-hidden="true" /><input ref={search} type="search" aria-label="Search models" placeholder="Search models…" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <div className="model-menu-content">
        <div className="model-providers" role="group" aria-label="Provider">
          {services?.map((item) => <button type="button" key={item.id} className="model-provider" aria-label={item.name} title={item.name} aria-pressed={service === item.id}
            onClick={() => { setService(item.id); setQuery(""); setProblem(""); }}><Logo id={item.id} name={item.name} /></button>)}
          <button type="button" className="model-provider model-provider-add" aria-label="Add a provider" title="Add a provider" onClick={() => { setOpen(false); openSettings(); }}><span className="app-icon"><Plus aria-hidden="true" /></span></button>
        </div>
        <div className="model-choices" aria-label={`${(shown ?? selectedService).name} models`}>
          <h4>{(shown ?? selectedService).name}</h4>
          {visible.map((item) => <button type="button" key={item.id} className="model-choice" disabled={busy || !shown || (scope === "counterpart" && profile.id === DEFAULT_COUNTERPART_ID)}
            aria-pressed={service === scopeService && item.id === scopeId}
            onClick={() => void save({ kind: "configured", provider: shown!.provider, modelId: item.id, ...(shown!.baseUrl && { baseUrl: shown!.baseUrl }) })}>
            <span>{item.name && item.name !== item.id ? <>{item.name}{!sameWords(item.name, item.id) && <small>{item.id}</small>}</> : item.id}</span>
            {service === scopeService && item.id === scopeId && <Check aria-hidden="true" />}
          </button>)}
          {!visible.length && <p className="model-menu-note">{listing || (query ? "No models match your search." : "No models available for this provider.")}</p>}
          {listing && visible.length > 0 && <p className="model-menu-note">{listing}</p>}
        </div>
      </div>
      <div className="model-menu-footer">
        <label>Apply to <select aria-label="Apply model to" value={scope} onChange={(event) => setScope(event.target.value as "chat" | "counterpart")}>
          <option value="chat">This chat</option><option value="counterpart" disabled={profile.id === DEFAULT_COUNTERPART_ID}>Every chat with {profile.name}</option>
        </select></label>
        {currentOverride && <button type="button" className="quiet-button" disabled={busy} onClick={() => void save(null)}>{scope === "chat" ? `Use ${profile.name}'s model` : "Use default model"}</button>}
        {scope === "counterpart" && working && <p className="model-menu-note">Changing the counterpart model stops its current work.</p>}
        {problem && <p role="alert" className="inline-error">{problem}</p>}
      </div>
    </div>}
  </div>;
}
