import { useCallback, useEffect, useEffectEvent, useId, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { ArrowUp, ArrowUpRight, FilePlus2, FolderOpen, ImagePlus, ListChecks, LoaderCircle, PanelRight, Play, Plus, RotateCcw, Square, X } from "lucide-react";
import { fromOthers, attachmentChars, DEFAULT_COUNTERPART_ID, type ApprovalDecision, type Attachment, type ConfiguredModel, type Conversation, type CounterpartChoice, type CounterpartProfile, type CounterpartTemplate, type DualState, type Alert, type Inbox, type Run, type Settings } from "@opendual/protocol";
import type { ChatPlace, DesktopApi, FeedState, FolderStatus, RemoteState } from "../shared/bridge.ts";
import { errorText } from "../shared/model-setup.ts";
import { AlertCards, ProactiveOffer } from "./alerts.tsx";
import { ApprovalCard } from "./approval.tsx";
import { attachmentRefusal, attachmentsChars, formatChars, IMAGE_ACCEPT, readFileAttachment, readImageAttachment, TEXT_ACCEPT } from "./attachments.ts";
import { CounterpartWizard } from "./counterpart-wizard.tsx";
import { Avatar, startersFor } from "./identity.tsx";
import { InboxPanel } from "./inbox.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";
import { projectFile } from "@opendual/protocol/web-link";
import { MessageActions } from "./message-actions.tsx";
import { onComputer, opensSetup } from "./setup.tsx";
import { DualPage } from "./dual.tsx";
import { ArchiveCounterpart, DeleteChat, EditCounterpart, RenameChat } from "./manage.tsx";
import { ModelPicker, serviceIn } from "./model-picker.tsx";
import { PanelEdge, ROOMY_WIDTH, savedPanelWidth, savePanelWidth } from "./panel-edge.tsx";
import { ProfilePanel, type Tab } from "./profile-panel.tsx";
import { quietNow, readQuietHours } from "./quiet.ts";
import { Replay } from "./replay.tsx";
import { Routines } from "./routines.tsx";
import { Rail } from "./rail.tsx";
import { SettingsDialog, type SettingsTab } from "./settings.tsx";
import { Setup } from "./setup.tsx";
import { TeamCard } from "./team-card.tsx";
import { ComposerUsage } from "./usage.tsx";
import { readView, saveView, shows, type View } from "./view.tsx";
import { WorkSteps } from "./work-steps.tsx";
import { ConnectCards } from "./connect-card.tsx";
import { automatedRequest, canContinue, chatsFor, colorOf, CONTINUE_TEXT, emptyThread, endedWell, foldReply, workSteps, endingText, mergeConversations, mergeThread, newsSince, askedTeam, offeredConnections, receiveEvent, recordApproval, recordRun, statusOf, wholeReply } from "@opendual/conversation";

const WHO_KEY = "opendual.counterpart";
const SEEN_KEY = "opendual.seen";
const STEPS_KEY = "opendual.steps";
const DUAL_LATER_KEY = "opendual.dual-later";
/** ponytail: polls every few seconds for other counterparts' status; push it over the event stream if this gets busy. */
const ACTIVITY_MS = 4_000;
const errorMessage = (error: unknown) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")
  : "Could not complete the request.";
const savedSeen = (): Record<string, number> => {
  try {
    const marks: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
    return marks && typeof marks === "object" && !Array.isArray(marks)
      ? Object.fromEntries(Object.entries(marks).filter((entry): entry is [string, number] => typeof entry[1] === "number")) : {};
  } catch { return {}; }
};
/** Work that finished before this window opened counts as seen until the owner has looked at a counterpart once. */
const openedAt = Date.now();
const savedWho = () => { try { return localStorage.getItem(WHO_KEY) ?? DEFAULT_COUNTERPART_ID; } catch { return DEFAULT_COUNTERPART_ID; } };

/** What the window shows before the Inbox is first read. */
const unreadInbox: Inbox = { active: [], recent: [] };

export function App({ api }: { api: DesktopApi }) {
  const [profiles, setProfiles] = useState<CounterpartProfile[]>([]);
  const [who, setWho] = useState(savedWho);
  const whoNow = useRef(who);
  useEffect(() => { whoNow.current = who; }, [who]);
  const [inbox, setInbox] = useState(unreadInbox);
  const activity = inbox.active;
  const [seen, setSeen] = useState(savedSeen);
  const [showSteps, setShowSteps] = useState(() => { try { return localStorage.getItem(STEPS_KEY) !== "hidden"; } catch { return true; } });
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selection, select] = useState<string | null>();
  const selected = selection ?? null;
  const [thread, setThread] = useState(() => emptyThread(null));
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [draftModels, setDraftModels] = useState<Record<string, ConfiguredModel | undefined>>({});
  const [connection, setConnection] = useState<FeedState>("connecting");
  const [routines, setRoutines] = useState<"list" | "suggest">();
  /** The task whose browser pictures are shown. */
  const [replay, setReplay] = useState<string>();
  const [suggestFor, setSuggestFor] = useState<string>();
  /** How much is shown on this device. Someone who used OpenDual before there was a choice keeps everything. */
  const [chosenView, setChosenView] = useState(readView);
  const view = chosenView ?? "advanced";
  const [standard, advanced] = [shows(view, "standard"), shows(view, "advanced")];
  const firstPanel = (next: View) => shows(next, "advanced") && window.innerWidth >= 1100 ? "profile" as const : null;
  const [panel, setPanel] = useState<"profile" | "inbox" | null>(() => firstPanel(view));
  function chooseView(next: View) {
    saveView(next);
    setChosenView(next);
    setPanel(firstPanel(next));
  }
  const [tab, setTab] = useState<Tab>("profile");
  const [panelFull, setPanelFull] = useState(false);
  const [panelWidth, setPanelWidth] = useState(savedPanelWidth);
  /** The owner is using a bot's browser, which needs more room than the panel usually takes. */
  const [roomy, setRoomy] = useState(false);
  const workspaceBox = useRef<HTMLDivElement>(null);
  /** The counterpart being edited or archived. */
  const [managing, setManaging] = useState<{ kind: "edit" | "archive"; id: string }>();
  /** The chat being renamed or deleted. */
  const [managingChat, setManagingChat] = useState<{ kind: "rename" | "delete"; chat: Conversation }>();
  const [settingsOpen, setSettingsOpen] = useState<SettingsTab | false>(false);
  /** Adding a bot, with the area it starts in. */
  const [creating, setCreating] = useState<{ areaId?: string } | false>(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [problem, setProblem] = useState("");
  /** What the owner has attached to the message being written, and why the last pick was refused. */
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachProblem, setAttachProblem] = useState("");
  const [attaching, setAttaching] = useState(false);
  const textPicker = useRef<HTMLInputElement>(null);
  const imagePicker = useRef<HTMLInputElement>(null);
  const [workspace, setWorkspace] = useState<FolderStatus>();
  const [settings, setSettings] = useState<Settings>();
  const [attempt, retry] = useState(0);
  /** Settings while first-run setup is unfinished. */
  const [setup, setSetup] = useState<Settings>();
  /** Who the owner's Dual is; null on a server too old to have one. */
  const [dual, setDual] = useState<DualState | null>();
  const [templates, setTemplates] = useState<CounterpartTemplate[]>([]);
  const [dualOpen, setDualOpen] = useState(false);
  const [dualLater, setDualLater] = useState(false);
  /** Setup was closed in this window, so a server with no Dual yet does not open it again at once. */
  const setupClosed = useRef(false);
  /** After setup's first task: what to expect from it, until dismissed. */
  const [tip, setTip] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const following = useRef(true);

  useEffect(() => {
    api.ready();
  }, [api]);
  const [computers, setComputers] = useState<RemoteState>();
  /** Switching restarts the host and reloads the window; until then the window says so instead of showing the old host failing. */
  const [switching, setSwitching] = useState<string>();
  useEffect(() => { void api.remote().then(setComputers, () => {}); }, [api, settingsOpen]);
  useEffect(() => {
    if (settingsOpen) return;
    let current = true;
    void Promise.all([api.settings(), api.dual(), api.remote()]).then(([value, state, remote]) => {
      if (!current) return;
      setSettings(value);
      setDual(state);
      setComputers(remote);
      try { setDualLater(localStorage.getItem(onComputer(DUAL_LATER_KEY, remote.active)) !== null); } catch { /* offered again */ }
      if (opensSetup(value, state, setupClosed.current)) setSetup(value);
    }).catch(() => {});
    void api.templates().then((items) => { if (current) setTemplates(items); }).catch(() => {});
    void api.workspace().then((value) => { if (current) setWorkspace(value); }).catch(() => {});
    return () => { current = false; };
  }, [api, attempt, settingsOpen]);
  useEffect(() => {
    let current = true;
    void api.counterparts().then((items) => {
      if (!current) return;
      setProfiles(items);
      // A remembered counterpart that was removed falls back to the default Dual. An archived one opens read-only.
      if (items.some((item) => item.id === who)) return;
      setWho(DEFAULT_COUNTERPART_ID);
      setProblem(""); // its chats could not be found either
    }).catch(() => {});
    return () => { current = false; };
  }, [api, attempt, who]);
  useEffect(() => {
    try { localStorage.setItem(WHO_KEY, who); } catch { /* the default Dual opens next time */ }
  }, [who]);
  // The open counterpart's finished work is seen as it arrives.
  useEffect(() => {
    const latest = Math.max(openedAt, ...inbox.recent.filter((item) => item.counterpartId === who).map((item) => item.finishedAt));
    setSeen((marks) => (marks[who] ?? 0) >= latest ? marks : { ...marks, [who]: latest });
  }, [who, inbox.recent]);
  useEffect(() => {
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* everything counts as seen next time */ }
  }, [seen]);
  useEffect(() => {
    try { localStorage.setItem(STEPS_KEY, showSteps ? "shown" : "hidden"); } catch { /* shown again next time */ }
  }, [showSteps]);
  useEffect(() => {
    let current = true;
    const poll = () => void api.inbox().then((items) => { if (current) setInbox(items); }).catch(() => {});
    poll();
    const timer = setInterval(poll, ACTIVITY_MS);
    return () => { current = false; clearInterval(timer); };
  }, [api]);
  /** The Inbox as last looked at for news. The first one read is only where to start from. */
  const lastInbox = useRef(unreadInbox);
  /** The alerts whose cards are up, newest first. */
  const [popped, setPopped] = useState<string[]>([]);
  useEffect(() => {
    const before = lastInbox.current;
    lastInbox.current = inbox;
    if (before === unreadInbox || quietNow(readQuietHours(), new Date())) return;
    const news = newsSince(before, inbox);
    const alerts = news.flatMap(({ alert }) => alert ? [alert.id] : []);
    if (alerts.length) setPopped((shown) => [...alerts, ...shown]);
    for (const { text, alert: _alert, ...chat } of news) {
      void api.notify({ ...chat, title: profiles.find(({ id }) => id === chat.counterpartId)?.name ?? "OpenDual", body: text }).catch(() => {});
    }
  }, [api, inbox, profiles]);
  const dismissAlert = useCallback((id: string) => setPopped((shown) => shown.filter((item) => item !== id)), []);
  const answerAlert = useCallback((id: string, action: "seen" | "mute") => {
    setInbox((items) => ({ ...items, alerts: items.alerts?.map((alert) => alert.id === id ? { ...alert, seen: true } : alert) }));
    void api.answerAlert(id, action).catch((error: unknown) => { if (action === "mute") setProblem(errorMessage(error)); });
  }, [api]);
  // Opening an alert's chat, from wherever, is seeing it on every screen.
  const openAlert = inbox.alerts?.find((alert) => alert.conversationId === selected && !alert.seen)?.id;
  useEffect(() => { if (openAlert) answerAlert(openAlert, "seen"); }, [openAlert, answerAlert]);
  useEffect(() => {
    let current = true;
    setConnection("connecting");
    void api.list(who).then((items) => {
      if (!current) return;
      setConversations((existing) => chatsFor(who, existing, items));
      select((id) => id === undefined ? items[0]?.id ?? null : id);
      setConnection("live");
    }).catch((error: unknown) => {
      if (current) {
        setProblem(errorMessage(error));
        setConnection("reconnecting");
      }
    });
    return () => { current = false; };
  }, [api, attempt, who]);
  useEffect(() => {
    setThread(emptyThread(selected));
    following.current = true;
    if (!selected) return;
    let current = true;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    const load = () => api.conversation(selected).then((snapshot) => {
      if (current) setThread((state) => mergeThread(state, selected, snapshot));
    }).catch((error: unknown) => {
      if (current) setProblem(errorMessage(error));
    });
    const unsubscribe = api.onEvent((event) => {
      if (event.conversationId !== selected) return;
      setThread((state) => receiveEvent(state, event));
      // A new Dual joined the sidebar, approved here or on the phone.
      if (event.data.type === "approval.updated" && event.data.approval.choice) void api.counterparts().then((items) => { if (current) setProfiles(items); }).catch(() => {});
      if (event.data.type === "run.updated" && event.data.run.status !== "running") {
        clearTimeout(refresh);
        refresh = setTimeout(() => { void load(); }, 90);
      }
    });
    const clearStatus = api.onStatus((status) => {
      if (status.conversationId === selected) setConnection(status.state);
    });
    void load();
    void api.watch(selected).catch((error: unknown) => { if (current) setProblem(errorMessage(error)); });
    return () => {
      current = false;
      clearTimeout(refresh);
      unsubscribe();
      clearStatus();
      void api.watch(null).catch(() => {});
    };
  }, [api, selected, attempt]);
  useEffect(() => {
    if (following.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [thread]);
  useEffect(() => {
    const box = scroll.current;
    if (!box) return;
    const observer = new ResizeObserver(() => {
      if (following.current) box.scrollTop = box.scrollHeight;
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [setup]); // setup replaces the transcript, so a new one is observed after it

  const me = profiles.find(({ id }) => id === who);
  const name = me?.name ?? "OpenDual";
  const current = thread.id === selected ? thread : emptyThread(selected);
  const asking = current.approvals.find(({ status }) => status === "pending")?.id;
  // The question is in the chat, which the full panel would cover.
  useEffect(() => { if (asking) setPanelFull(false); }, [asking]);
  const chat = conversations.find(({ id }) => id === selected);
  const selectedTitle = chat?.title;
  const draftKey = selected ?? `new:${who}`;
  const draft = drafts[draftKey] ?? "";
  // Stop targets the typed request first; a real-time turn is short and ends on its own.
  const pick = (lane: Run["lane"], status: Run["status"]) => current.runs.find((run) => run.lane === lane && run.status === status);
  const active = pick("normal", "running") ?? pick("normal", "queued") ?? pick("realtime", "running") ?? pick("realtime", "queued");
  const chronicle = [...current.runs].sort((left, right) => left.createdAt - right.createdAt);
  /** Everything in a chat an email, a meeting or another bot started asks each time, so its questions offer no standing permission. */
  const othersIn = chronicle.some(({ origin }) => fromOthers(origin) || origin.type === "team");
  const empty = !chronicle.length && !current.messages.length;

  function updateDraft(text: string) {
    if (selection === undefined) select((id) => id ?? null);
    setDrafts((existing) => ({ ...existing, [draftKey]: text }));
  }

  function openChat(counterpartId: string, id: string | null) {
    if (counterpartId !== who) {
      setConversations([]);
      setWho(counterpartId);
    } else if (id && !conversations.some((item) => item.id === id)) reload(); // started since the list was read, by new email for example
    if (!id) void api.watch(null).catch(() => {});
    select(id);
    setPanelFull(false); // it would cover the chat
    setProblem("");
    // Attachments belong to the message being written, so another chat starts with none.
    setAttachments([]);
    setAttachProblem("");
    // Once the panel no longer covers it.
    requestAnimationFrame(() => composer.current?.focus());
  }

  function switchTo(counterpartId: string) {
    if (counterpartId === who) return;
    setConversations([]);
    setWho(counterpartId);
    select(undefined); // the list load opens its latest chat
    setPanelFull(false);
    setProblem("");
    setAttachments([]);
    setAttachProblem("");
  }

  function chatDeleted(id: string) {
    setManagingChat(undefined);
    setConversations((items) => items.filter((item) => item.id !== id));
    setDrafts(({ [id]: _gone, ...items }) => items);
    setDraftModels(({ [id]: _gone, ...items }) => items);
    if (selected === id) openChat(who, conversations.find((item) => item.id !== id)?.id ?? null);
    void api.inbox().then(setInbox).catch(() => {});
  }

  /** Reads the file the owner picked and adds it to the message, or says why it cannot be attached. */
  async function attach(kind: AttachKind, file: File | undefined) {
    if (!file || attaching) return;
    setAttachProblem("");
    setAttaching(true);
    try {
      const { attachment, cut } = kind === "text" ? await readFileAttachment(file, api.readDocument) : { attachment: await readImageAttachment(file), cut: false };
      const refusal = attachmentRefusal(attachments, attachment);
      if (refusal) setAttachProblem(refusal);
      else {
        setAttachments((current) => [...current, attachment]);
        if (cut) setAttachProblem(attachment.name.toLowerCase().endsWith(".zip")
          ? `Only part of ${attachment.name} fits a message. For all of it, unpack the ZIP in the project folder and ask about it there.`
          : `${attachment.name} is long, so only its first part fits a message. For all of it, put the file in the project folder and ask about it there.`);
      }
    } catch (error) {
      setAttachProblem(errorText(error, "That file could not be attached."));
    } finally {
      setAttaching(false);
      if (textPicker.current) textPicker.current.value = "";
      if (imagePicker.current) imagePicker.current.value = "";
    }
  }

  function removeAttachment(index: number) {
    setAttachments((current) => withoutAttachment(current, index));
    setAttachProblem("");
  }

  /** Opens the system picker for one kind of attachment. The renderer never learns a path: only the chosen File. */
  function openPicker(kind: AttachKind) {
    (kind === "text" ? textPicker.current : imagePicker.current)?.click();
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending || (!draft.trim() && !attachments.length)) return;
    setProblem("");
    setAttachProblem("");
    setSending(true);
    try {
      let id = selected;
      if (!id) {
        const title = (draft.trim() || attachments[0]?.name || "New conversation").replace(/\s+/g, " ").slice(0, 72);
        const created = await api.create(title, who);
        // The owner may have gone to another bot meanwhile; its list and its open chat stay as they are.
        const here = whoNow.current === who;
        if (here) setConversations((items) => mergeConversations(items, [created]));
        setDrafts((items) => ({ ...items, [created.id]: draft, [draftKey]: items[draftKey] === draft ? "" : items[draftKey] ?? "" }));
        id = created.id;
        if (here) select((currentId) => currentId ?? created.id);
      }
      const pendingModel = draftModels[draftKey];
      if (pendingModel) {
        // Keep the selection with the new chat if saving fails, so the next send can try again.
        setDraftModels((items) => ({ ...items, [id]: pendingModel, [draftKey]: id === draftKey ? pendingModel : undefined }));
        const updated = await api.setChatModel(id, pendingModel);
        setConversations((items) => items.map((item) => item.id === id ? updated : item));
        setDraftModels((items) => ({ ...items, [id]: undefined }));
      }
      const run = await api.send(id, draft, attachments);
      setDrafts((items) => items[id] === draft ? { ...items, [id]: "" } : items);
      setAttachments([]);
      setThread((state) => recordRun(state, run));
      const snapshot = await api.conversation(id);
      setThread((state) => mergeThread(state, id, snapshot));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setSending(false);
      composer.current?.focus();
    }
  }

  async function retryReply(text: string) {
    if (!selected || sending || active || archived || me?.paused) return;
    const id = selected;
    setProblem("");
    setSending(true);
    try {
      const run = await api.send(id, text);
      setThread((state) => recordRun(state, run));
      const snapshot = await api.conversation(id);
      setThread((state) => mergeThread(state, id, snapshot));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setSending(false);
    }
  }

  async function stop(run: Run) {
    setStopping(true);
    try {
      const updated = await api.stop(run.id);
      setThread((state) => recordRun(state, updated));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setStopping(false);
    }
  }

  async function decide(id: string, decision: ApprovalDecision, choice?: CounterpartChoice) {
    try {
      const approval = await api.decide(id, decision, choice);
      setThread((state) => recordApproval(state, approval));
      void api.inbox().then(setInbox).catch(() => {});
    } catch (error) {
      throw new Error(errorMessage(error));
    }
  }

  /** Opens a new Dual's first chat with a suggested message ready to send. */
  function openNew(conversation: Conversation, firstTask: string) {
    retry((count) => count + 1); // picks up the new profile
    setConversations([conversation]);
    setWho(conversation.counterpartId ?? DEFAULT_COUNTERPART_ID);
    setDrafts((items) => ({ ...items, [conversation.id]: items[conversation.id] ?? firstTask }));
    select(conversation.id);
    setProblem("");
  }

  async function openProposed(id: string, firstTask: string) {
    try {
      const chats = await api.list(id);
      const first = chats.at(-1);
      // Suggest the first task only in the chat made with it, while nothing was said there.
      if (chats.length === 1 && first && !(await api.conversation(first.id)).messages.length) openNew(first, firstTask);
      else switchTo(id);
    } catch (error) {
      setProblem(errorMessage(error));
    }
  }

  function changed(profile: CounterpartProfile) {
    setProfiles((items) => items.map((item) => item.id === profile.id ? profile : item));
    setManaging(undefined);
    void api.inbox().then(setInbox).catch(() => {});
  }

  const reload = () => retry((count) => count + 1);

  async function bringBack(profile: CounterpartProfile, change: { status: "active" } | { paused: false }) {
    try {
      changed(await api.updateCounterpart(profile.id, { revision: profile.revision, ...change }));
    } catch (error) {
      setProblem(errorMessage(error));
      reload(); // a stale revision is refused; reload the profiles
    }
  }

  /** From a notification. The chat may be open already, with a message being written in it. A form that is open stays: it may hold unsaved text. */
  const openFromNotification = useEffectEvent(({ counterpartId, conversationId }: ChatPlace) => {
    setReplay(undefined);
    if (conversationId === selected) setPanelFull(false);
    else openChat(counterpartId, conversationId);
  });
  useEffect(() => api.onOpenChat((chat) => openFromNotification(chat)), [api]);

  const openLink = useCallback((url: string) => {
    void (projectFile(url) ? api.openFile(url) : api.openLink(url)).catch((error: unknown) => setProblem(errorMessage(error)));
  }, [api]);

  if (setup) {
    return <Setup view={chosenView ?? (setup.setupDone ? "advanced" : "easy")} chooseView={chooseView} api={api} initial={setup} dual={dual} computer={computers?.active ?? null} finish={(next) => {
      setupClosed.current = true;
      setSetup(undefined);
      setDual((state) => state && { ...state, fresh: false });
      retry((count) => count + 1); // the provider, the folder and the bots may have changed
      if (!next) return;
      if (next.bot) {
        void openProposed(next.bot, next.draft);
        setTip(true);
        return;
      }
      setWho(DEFAULT_COUNTERPART_ID);
      select(null);
      setDrafts((items) => ({ ...items, [`new:${DEFAULT_COUNTERPART_ID}`]: next.draft }));
      setPanel(advanced ? "profile" : null);
      setTip(true);
    }} />;
  }

  const switchComputer = (id: string | null) => {
    if (switching || computers?.active === id || (id === null && !computers?.active)) return;
    setSwitching(id === null ? "this computer" : computers?.servers.find((server) => server.id === id)?.name ?? "the server");
    void api.switchComputer(id).catch((error: unknown) => {
      setSwitching(undefined);
      setProblem(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") : "Could not switch.");
    });
  };
  const area = dual?.dual?.areas.find(({ id }) => id === me?.areaId);
  const tone = me && !me.paused ? statusOf(me.id, activity).tone : "idle";
  const pleased = !me?.paused && endedWell(who, inbox.recent);
  const laterDual = () => {
    setDualLater(true);
    try { localStorage.setItem(onComputer(DUAL_LATER_KEY, computers?.active ?? null), "1"); } catch { /* offered again next time */ }
  };
  const archived = me?.status === "archived";
  const managed = profiles.find(({ id }) => id === managing?.id);
  const width = roomy ? Math.max(panelWidth, ROOMY_WIDTH) : panelWidth;
  /** Whether replies show their steps. Below Advanced the view decides, since the menu that turns them off is not there. */
  const steps = advanced ? showSteps : standard;
  const openPanel = (next: Tab) => { setPanel("profile"); setTab(next); };
  return (
    <div ref={workspaceBox} className={`workspace ${panel ? "workspace-with-panel" : ""} ${panel === "profile" && panelFull ? "workspace-panel-full" : ""}`}
      style={{ "--cp": colorOf(me), "--panel-width": `${width}px` } as CSSProperties}>
      {switching && <div className="switching" role="status" aria-live="polite"><LoaderCircle className="spin" aria-hidden="true" />Switching to {switching}…</div>}
      <Rail view={view} api={api} computers={computers} switchComputer={api.signOut ? undefined : switchComputer} addComputer={() => setSettingsOpen("remote")} routines={() => setRoutines("list")} profiles={profiles} who={who} activity={activity} ended={inbox.recent} recent={quietNow(readQuietHours(), new Date()) ? [] : inbox.recent} seen={(id) => seen[id] ?? openedAt} conversations={conversations} selected={selected}
        connection={connection} unseen={inbox.alerts?.filter(({ seen: known }) => !known).length ?? 0} inboxOpen={panel === "inbox"} inbox={() => setPanel((open) => open === "inbox" ? null : "inbox")} switchTo={switchTo} openChat={openChat} newChat={(id) => openChat(id, null)}
        renameChat={(item) => setManagingChat({ kind: "rename", chat: item })} deleteChat={(item) => setManagingChat({ kind: "delete", chat: item })}
        exportChat={(item) => void api.exportChat(item.id).catch((error: unknown) => setProblem(errorMessage(error)))} create={(areaId) => setCreating({ areaId })} dual={dual} openDual={() => dual?.dual ? setDualOpen(true) : settings && setSetup(settings)}
        edit={(id) => setManaging({ kind: "edit", id })} archive={(id) => setManaging({ kind: "archive", id })} settings={() => setSettingsOpen("model")} usage={() => setSettingsOpen("spending")} />

      <main className="chat">
        <header className="chat-heading">
          <Avatar key={me?.id} profile={me} size={28} state={tone} pleased={pleased} />
          <div className="chat-who">
            <h1>{name}</h1>
            {standard && <p title={selectedTitle}>{[area?.name, selectedTitle === name ? undefined : selectedTitle ?? "New conversation"].filter(Boolean).join(" · ")}</p>}
          </div>
          <div className="chat-chips">
            {advanced && me?.workspace && <span className="icon-badge" role="img"
              title="Can read and change files" aria-label="Can read and change files">
              <FolderOpen aria-hidden="true" />
            </span>}
            {advanced && <ActivityMenu showSteps={showSteps} toggleSteps={() => setShowSteps((shown) => !shown)} history={() => openPanel("activity")} />}
            {standard && <button type="button" className="icon-button" aria-label="Counterpart panel" title="Profile, abilities, activity and memory" aria-pressed={panel === "profile"}
              aria-controls={panel === "profile" ? "profile-panel" : undefined} onClick={() => setPanel((open) => open === "profile" ? null : "profile")}>
              <PanelRight aria-hidden="true" />
            </button>}
          </div>
        </header>
        <div className="transcript" ref={scroll} onScroll={(event) => {
          const box = event.currentTarget;
          following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 100;
        }}>
          {empty ? <div className="empty-view">
            <Avatar key={me?.id} profile={me} size={48} state={tone} pleased={pleased} />
            <h2>What should {name} work on?</h2>
            <p>{me?.responsibilities.length ? `${name} handles: ${me.responsibilities.join(", ").toLowerCase()}.` : "It takes on your work and remembers what matters."}</p>
            {!archived && <div className="starters">
              {startersFor(me, workspace?.own === false, templates).map((text) => <button type="button" key={text} onClick={() => { updateDraft(text); composer.current?.focus(); }}>{text}<ArrowUpRight aria-hidden="true" /></button>)}
            </div>}
          </div> : <div className="turns" aria-label="Conversation">
            {chronicle.map((run) => {
              const messages = current.messages.filter((message) => message.runId === run.id);
              // The notes it wrote on the way go in with its steps, when there are steps to open.
              const folded = (steps || !standard) && run.outcome === "done" && workSteps(current.events, run.id).length ? foldReply(messages, run.id) : undefined;
              const saved = folded?.answer ?? wholeReply(messages, run.id);
              // While a run is going its live stream is the full picture; once finished, the saved messages are.
              const live = run.status !== "finished" ? current.drafts[run.id] : undefined;
              const answer = live ? undefined : saved;
              const partial = live ?? (!saved ? current.drafts[run.id] : undefined);
              const approvals = current.approvals.filter(({ runId }) => runId === run.id);
              const waiting = approvals.some(({ status }) => status === "pending");
              return <section className="turn" key={run.id}>
                {messages.filter(({ role }) => role === "user").map((message) => {
                  const automated = automatedRequest(run.origin, message.text);
                  return automated ? <p className="turn-status" key={message.id}>{automated}</p> : <UserMessage key={message.id} text={message.text} attachments={message.attachments} />;
                })}
                <Reply profile={me} name={name}>
                  {steps && <WorkSteps folded={!advanced} events={current.events} runId={run.id} live={run.status !== "finished"} waiting={waiting} replay={advanced ? () => setReplay(run.id) : undefined}
                    notes={folded?.notes.length ? <MessageMarkdown text={folded.notes.join("\n\n")} openLink={openLink} /> : undefined} />}
                  {askedTeam(current.events, run.id) && <TeamCard api={api} runId={run.id} live={run.status !== "finished"} profiles={profiles} open={openChat} />}
                  {/* Kept in one place so a card keeps its note once answered; the styles put a waiting one last. */}
                  {approvals.map((approval) => <ApprovalCard key={approval.id} approval={approval} simple={!standard} decide={decide} who={name} apps={api.apps}
                    browse={async () => {
                      await api.browserAct(who, { type: "take" }).catch((error: unknown) => { throw new Error(errorMessage(error)); });
                      openPanel("computer");
                    }}
                    creating={{ api, folder: workspace?.path ?? null, others: profiles, open: (id, firstTask) => void openProposed(id, firstTask) }}
                    allow={othersIn || run.origin.type === "connector" || run.origin.type === "hand_off" ? undefined : async (id, folder) => { await api.allowFolder(id, { folder, days: 30, perDay: 10 }).catch((error: unknown) => { throw new Error(errorMessage(error)); }); }} />)}
                  {answer && <div>
                    <MessageMarkdown text={answer.text} openLink={openLink} />
                    {run.status === "finished" && <MessageActions key={answer.id} api={api} message={answer}
                      retry={run.id === chronicle.at(-1)?.id && run.origin.type === "message" && messages.some((item) => item.role === "user")
                        && !archived && !me?.paused ? () => void retryReply(messages.find((item) => item.role === "user")!.text) : undefined}
                      retryDisabled={sending || Boolean(active)} />}
                  </div>}
                  {partial && <MessageMarkdown text={partial} openLink={openLink} />}
                  <ConnectCards api={api} choices={offeredConnections(current.events, run.id)} bot={me} busy={Boolean(active)} paused={settingsOpen !== false} saved={changed} openSettings={setSettingsOpen}
                    reload={() => void api.counterparts().then(setProfiles).catch(() => {})} />
                  {run.status === "queued" && <p className="turn-status">Queued</p>}
                  {run.status === "running" && !partial && !waiting && <p className="turn-status"><span className="dot dot-green" />{name} is working…</p>}
                  {run.status === "finished" && run.outcome !== "done" && <RunProblem outcome={run.outcome} error={run.error} openSettings={() => setSettingsOpen("model")}
                    resume={run.id === chronicle.at(-1)?.id && canContinue(current, run) && !archived && !me?.paused ? () => void retryReply(CONTINUE_TEXT) : undefined}
                    disabled={sending || Boolean(active)} />}
                </Reply>
              </section>;
            })}
          </div>}
        </div>

        <div className="compose-region">
          {problem && <div className="error-banner" role="alert"><span>{problem}</span>
            <button type="button" className="quiet-button" onClick={() => { setProblem(""); retry((count) => count + 1); }}>Retry</button>
          </div>}
          {connection === "reconnecting" && !switching && <div className="state-notice" role="status">
            <span><strong>Can't reach OpenDual on {computers?.servers.find(({ id }) => id === computers.active)?.name ?? "this computer"}.</strong> It is trying again. Your message is kept.</span>
            <button type="button" className="button button-line" onClick={() => setSettingsOpen("status")}>Check status</button>
          </div>}
          {dual?.dual && <ProactiveOffer api={api} name={profiles.find(({ id }) => id === DEFAULT_COUNTERPART_ID)?.name ?? "your Dual"} checked={settingsOpen === false ? attempt : -1} />}
          {tip && <div className="first-tip" role="note">
            <p>Send it. OpenDual uses its enabled tools automatically.{steps && " Each step shows inside the reply."}</p>
            <button type="button" className="icon-button" aria-label="Dismiss tip" onClick={() => setTip(false)}><X aria-hidden="true" /></button>
          </div>}
          {dual && !dual.dual && !dualLater && <div className="state-notice">
            <span><strong>Set up your Dual.</strong> Say what you do, and get bots for each part of your work. What you have now stays.</span>
            <button type="button" className="quiet-button" onClick={laterDual}>Not now</button>
            <button type="button" className="button button-line" disabled={!settings} onClick={() => setSetup(settings)}>Set up</button>
          </div>}
          {workspace?.unavailable && <div className="state-notice" role="status">
            <span><strong>Your project folder can't be opened.</strong> OpenDual is using its own empty folder until it is back.</span>
            <button type="button" className="button button-line" onClick={() => setSettingsOpen("folder")}>Check folder</button>
          </div>}
          {suggestFor === who && me && !archived && <div className="state-notice">
            <button className="link-button" onClick={() => { setSuggestFor(undefined); setRoutines("suggest"); }}>Set up a suggested automation for {me.name}</button>
            <button className="quiet-button" onClick={() => setSuggestFor(undefined)}>Dismiss</button>
          </div>}
          {archived && me ? <div className="archived-bar" role="status">
            <span><strong>{name} is archived.</strong> Its chats are read-only, and its automations are paused.</span>
            <button type="button" className="button button-primary" onClick={() => void bringBack(me, { status: "active" })}><RotateCcw aria-hidden="true" />Restore</button>
          </div> : me?.paused ? <div className="archived-bar" role="status">
            <span><strong>{name} is paused.</strong> Nothing new starts, and its repeating automations skip.</span>
            <button type="button" className="button button-primary" onClick={() => void bringBack(me, { paused: false })}><Play aria-hidden="true" />Resume</button>
          </div> : <form className="composer" onSubmit={(event) => void send(event)}>
            {attachments.length > 0 && <AttachmentChips attachments={attachments} remove={removeAttachment} />}
            <textarea ref={composer} aria-label={`Message ${name}`} placeholder={`Message ${name}`} rows={1} maxLength={16000} value={draft}
              onChange={(event) => updateDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }} />
            {attachProblem && <p className="inline-error attach-problem" role="alert">{attachProblem}</p>}
            <div className="composer-toolbar">
              <div className="composer-tools">
                <AttachMenu pick={(kind) => chooseAttachment(kind, openPicker)} busy={attaching} />
                <input ref={textPicker} className="attach-file-input" type="file" accept={TEXT_ACCEPT} aria-label="Choose a file"
                  onChange={(event) => void attach("text", event.target.files?.[0])} />
                <input ref={imagePicker} className="attach-file-input" type="file" accept={IMAGE_ACCEPT} aria-label="Choose a picture"
                  onChange={(event) => void attach("image", event.target.files?.[0])} />
                {advanced && me && settings && <ModelPicker key={`${who}:${draftKey}`} api={api} profile={me} chat={chat} settings={settings} working={activity.some((item) => item.counterpartId === who)}
                  pendingModel={draftModels[draftKey]} savedPending={(model) => setDraftModels((items) => ({ ...items, [draftKey]: model ?? undefined }))}
                  savedProfile={changed} reload={reload} openSettings={() => setSettingsOpen("model")}
                  savedChat={(saved) => { setDraftModels((items) => ({ ...items, [saved.id]: undefined })); setConversations((items) => items.map((item) => item.id === saved.id ? saved : item)); }} />}
                {advanced && me && settings && <ComposerUsage api={api} service={serviceIn(me, draftModels[draftKey] ?? chat?.model, settings).id} working={Boolean(active)} open={() => setSettingsOpen("spending")} />}
              </div>
              <div className="compose-actions">
                {active && <button type="button" className="button button-line" disabled={stopping} onClick={() => void stop(active)}><Square aria-hidden="true" />Stop</button>}
                <button type="submit" className="icon-button send-button" aria-label="Send message" title="Send message" disabled={(!draft.trim() && !attachments.length) || sending}><ArrowUp aria-hidden="true" /></button>
              </div>
            </div>
          </form>}
        </div>
      </main>

      {panel && !(panel === "profile" && panelFull) && <PanelEdge box={workspaceBox} width={width} done={(next) => { setRoomy(false); setPanelWidth(next); savePanelWidth(next); }} />}
      {panel === "inbox" && <InboxPanel inbox={inbox} profiles={profiles} open={openChat} close={() => setPanel(null)} />}
      {panel === "profile" && <ProfilePanel key={`${who}:${selected ?? "new"}`} api={api} dual={dual?.dual} openDual={() => setDualOpen(true)} profile={me} profiles={profiles} settings={settings} thread={current}
        folder={workspace?.path ?? null} tab={tab} setTab={setTab} close={() => setPanel(null)} changed={changed} reload={reload}
        working={activity.some((item) => item.counterpartId === who)} state={tone} pleased={pleased} paused={settingsOpen !== false} openApps={() => setSettingsOpen("apps")}
        edit={() => setManaging({ kind: "edit", id: who })} archive={() => setManaging({ kind: "archive", id: who })} restore={() => { if (me) void bringBack(me, { status: "active" }); }}
        openChat={(id) => openChat(who, id)} full={panelFull} setFull={setPanelFull} widen={setRoomy} server={Boolean(computers?.active)} />}
      <AlertCards alerts={popped.flatMap((id): Alert[] => inbox.alerts?.filter((alert) => alert.id === id && !alert.seen) ?? [])} profiles={profiles} dismiss={dismissAlert}
        open={(alert) => { answerAlert(alert.id, "seen"); openChat(alert.counterpartId, alert.conversationId); }} mute={(alert) => answerAlert(alert.id, "mute")} />
      {managing?.kind === "edit" && managed && <EditCounterpart api={api} dual={dual?.dual} profile={managed} working={activity.some((item) => item.counterpartId === managed.id)}
        dismiss={() => setManaging(undefined)} saved={changed} reload={reload} />}
      {managing?.kind === "archive" && managed && <ArchiveCounterpart api={api} profile={managed} activity={activity}
        dismiss={() => setManaging(undefined)} saved={changed} reload={reload} />}
      {managingChat?.kind === "rename" && <RenameChat api={api} chat={managingChat.chat} dismiss={() => setManagingChat(undefined)}
        saved={(saved) => { setManagingChat(undefined); setConversations((items) => items.map((item) => item.id === saved.id ? saved : item)); }} />}
      {managingChat?.kind === "delete" && <DeleteChat api={api} chat={managingChat.chat} name={name} dismiss={() => setManagingChat(undefined)}
        deleted={() => chatDeleted(managingChat.chat.id)} />}
      {settingsOpen && <SettingsDialog view={view} chooseView={chooseView} bots={profiles.filter(({ id, status }) => id !== DEFAULT_COUNTERPART_ID && status === "active").length} api={api} initial={settingsOpen} dismiss={() => {
        setSettingsOpen(false);
        void api.counterparts().then(setProfiles).catch(() => {}); // their access may have changed there
      }} />}
      {replay && <Replay api={api} runId={replay} name={name} dismiss={() => setReplay(undefined)} />}
      {routines && <Routines suggest={routines === "suggest"} api={api} profiles={profiles} who={who} selected={selected} zone={settings?.owner?.timeZone}
        dismiss={() => setRoutines(undefined)} open={(id, chatId) => { setRoutines(undefined); openChat(id, chatId); }} />}
      {dualOpen && dual?.dual && <DualPage api={api} dual={dual.dual} profiles={profiles} dismiss={() => setDualOpen(false)} saved={(state) => { setDual(state); setDualOpen(false); }} reload={reload} />}
      {creating && <CounterpartWizard api={api} dual={dual?.dual} area={creating.areaId} dismiss={() => { setCreating(false); reload(); /* the folder may have changed */ }} finish={(conversation, firstTask) => {
        setCreating(false);
        setSuggestFor(conversation.counterpartId ?? DEFAULT_COUNTERPART_ID);
        openNew(conversation, firstTask);
      }} />}
    </div>
  );
}

/** What the attach menu can start. */
export type AttachKind = "text" | "image";
/** The two choices, in one place so the menu and its test cannot drift apart. */
export const attachChoices = [
  { kind: "text", label: "Files", icon: FilePlus2 },
  { kind: "image", label: "Pictures", icon: ImagePlus },
] as const;
/** A menu choice starts its picker through this one call, so a choice can never open the wrong one. */
export function chooseAttachment(kind: AttachKind, pick: (kind: AttachKind) => void): void {
  pick(kind);
}

/** The attach menu's choices. The menu itself only decides when they show. */
export function AttachMenuItems({ pick, busy = false }: { pick: (kind: AttachKind) => void; busy?: boolean }) {
  return <>
    {attachChoices.map(({ kind, label, icon: Icon }) => <button key={kind} type="button" role="menuitem" disabled={busy}
      title={busy ? "Preparing an attachment" : `Attach ${label.toLowerCase()}`}
      onClick={() => chooseAttachment(kind, pick)}><Icon aria-hidden="true" />{label}</button>)}
  </>;
}

/** Chat display choices and the way to the run history. */
function AttachMenu({ pick, busy = false }: { pick: (kind: AttachKind) => void; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", key); };
  }, [open]);
  return <div className="attach-wrap" ref={root}>
    <button ref={trigger} type="button" className="icon-button" aria-label="Add attachment" title="Add attachment"
      aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      <Plus aria-hidden="true" />
    </button>
    {open && <div className="menu attach-menu" role="menu" aria-label="Attachments">
      <AttachMenuItems pick={(kind) => { setOpen(false); pick(kind); }} busy={busy} />
    </div>}
  </div>;
}

function ActivityMenu({ showSteps, toggleSteps, history }: { showSteps: boolean; toggleSteps: () => void; history: () => void }) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (open) menu.current?.querySelector<HTMLElement>("[role^=menuitem]")?.focus(); }, [open]);
  // Closing from inside the menu puts focus back on its button instead of losing it.
  const close = () => { setOpen(false); trigger.current?.focus(); };
  const pick = (action: () => void) => () => { action(); close(); };
  const move = (step: number) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + step + items.length) % items.length]?.focus();
  };
  return <div className="menu-wrap" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={(event) => {
      if (!open) return;
      if (event.key === "Escape") { event.stopPropagation(); close(); }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); move(event.key === "ArrowDown" ? 1 : -1); }
    }}>
    <button type="button" ref={trigger} className="icon-button" aria-label="Chat activity" title="Chat activity" aria-haspopup="menu" aria-expanded={open}
      onClick={() => setOpen((shown) => !shown)}><ListChecks aria-hidden="true" /></button>
    {open && <div className="menu" role="menu" ref={menu} aria-label="Chat activity">
      <button type="button" role="menuitemcheckbox" aria-checked={showSteps} onClick={pick(toggleSteps)}>Show work steps in replies</button>
      <button type="button" role="menuitem" onClick={pick(history)}>Open run history</button>
    </div>}
  </div>;
}

/** The attachments left after the owner removes the one at `index`. */
export function withoutAttachment(attachments: readonly Attachment[], index: number): Attachment[] {
  return attachments.filter((_, at) => at !== index);
}

/** What the composer has attached so far, each with its size and a way to take it off again. */
export function AttachmentChips({ attachments, remove }: { attachments: readonly Attachment[]; remove: (index: number) => void }) {
  return <ul className="attach-chips" aria-label="Attachments">
    {attachments.map((attachment, index) => <li key={`${attachment.name}:${index}`}>
      <span className="attach-chip-name">{attachment.name}</span>
      <span className="attach-chip-size">{formatChars(attachmentChars(attachment))}</span>
      <button type="button" className="icon-button attach-chip-remove" aria-label={`Remove ${attachment.name}`} title={`Remove ${attachment.name}`}
        onClick={() => remove(index)}><X aria-hidden="true" /></button>
    </li>)}
    <li className="attach-total">{formatChars(attachmentsChars(attachments))} in total</li>
  </ul>;
}

/** One attached text file: its name, and its contents shown as plain text when asked for. */
export function TextAttachment({ attachment, defaultOpen = false }: { attachment: Extract<Attachment, { kind: "text" }>; defaultOpen?: boolean }) {
  const [shown, setShown] = useState(defaultOpen);
  const id = useId();
  return <div className="message-attachment">
    <button type="button" className="chip chip-button" aria-expanded={shown} aria-controls={id} onClick={() => setShown((value) => !value)}>
      {attachment.name}<span className="attach-chip-size">{shown ? "Hide" : "Show"}</span>
    </button>
    {shown && <pre id={id} className="message-attachment-text" tabIndex={0}>{attachment.text}</pre>}
  </div>;
}

/** What the owner attached to a message they sent: files to read, pictures to look at. */
export function MessageAttachments({ attachments }: { attachments: readonly Attachment[] }) {
  return <div className="message-attachments">
    {attachments.map((attachment, index) => attachment.kind === "text"
      ? <TextAttachment key={`${attachment.name}:${index}`} attachment={attachment} />
      : <img key={`${attachment.name}:${index}`} className="message-image" alt={attachment.name}
        src={`data:${attachment.mediaType};base64,${attachment.data}`} />)}
  </div>;
}

function UserMessage({ text, attachments }: { text: string; attachments?: readonly Attachment[] }) {
  return <article className="message message-user" aria-label="You">
    {attachments?.length ? <MessageAttachments attachments={attachments} /> : null}
    {text && <p className="message-text" dir="auto">{text}</p>}
  </article>;
}

function Reply({ profile, name, children }: { profile: CounterpartProfile | undefined; name: string; children: ReactNode }) {
  return <article className="message message-assistant" aria-label={name}>
    <Avatar profile={profile} size={28} />
    <div className="reply-body">
      <p className="message-author">{name}</p>
      {children}
    </div>
  </article>;
}

/** A failed run says what went wrong and, where it can, how to fix it. */
function RunProblem({ outcome, error, openSettings, resume, disabled }: {
  outcome: Run["outcome"]; error: string | null; openSettings: () => void;
  /** Tells it to go on with the work, when some was under way. */
  resume?: () => void; disabled: boolean;
}) {
  const chatGpt = /not signed in to ChatGPT/.test(error ?? "");
  const key = /\b(401|403)\b|api key|unauthori[sz]ed/i.test(error ?? "");
  return <div className="run-problem" role="status">
    <strong>{chatGpt ? "ChatGPT is not connected" : key ? "The model rejected the API key" : endingText(outcome)}</strong>
    {error && <span>{error}</span>}
    {(chatGpt || key) && <button type="button" className="button button-line" onClick={openSettings}>Fix in Settings</button>}
    {resume && <button type="button" className="button button-line" disabled={disabled} onClick={resume}>Continue</button>}
  </div>;
}
