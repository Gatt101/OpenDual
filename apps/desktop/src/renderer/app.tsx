import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUp, ArrowUpRight, FolderOpen, PanelRight, Plus, Settings as SettingsIcon, Square, X } from "lucide-react";
import type { ApprovalDecision, Conversation, Run, Settings, TranscriptMessage, WorkspaceStatus } from "@opendual/protocol";
import type { DesktopApi, FeedState } from "../shared/bridge.ts";
import { ApprovalCard, words } from "./approval.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";
import { SettingsDialog } from "./settings.tsx";
import { Setup } from "./setup.tsx";
import { automatedRequest, emptyThread, mergeConversations, mergeThread, receiveEvent, recordApproval, recordRun } from "@opendual/conversation";
import { Timeline } from "./timeline.tsx";

const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const starters = ["What time is it?","Save a note to follow up tomorrow"];
const errorMessage = (error: unknown) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")
  : "Could not complete the request.";

export function App({ api }: { api: DesktopApi }) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selection, select] = useState<string | null>();
  const selected = selection ?? null;
  const [thread, setThread] = useState(() => emptyThread(null));
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [connection, setConnection] = useState<FeedState>("connecting");
  const [timeline, setTimeline] = useState(() => window.innerWidth >= 1000);
  const [settings, setSettings] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [problem, setProblem] = useState("");
  const [workspace, setWorkspace] = useState<WorkspaceStatus>();
  const [changingAccess, setChangingAccess] = useState(false);
  const [attempt, retry] = useState(0);
  /** Settings while first-run setup is unfinished. */
  const [setup, setSetup] = useState<Settings>();
  /** After setup's first task: what to expect from it, until dismissed. */
  const [tip, setTip] = useState<Settings["provider"]>();
  const scroll = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const following = useRef(true);

  useEffect(() => {
    api.ready();
  }, [api]);
  useEffect(() => {
    let current = true;
    void api.settings().then((value) => { if (current && !value.setupDone) setSetup(value); }).catch(() => {});
    return () => { current = false; };
  }, [api, attempt]);
  useEffect(() => {
    if (settings) return;
    let current = true;
    void api.workspace().then((value) => { if (current) setWorkspace(value); }).catch(() => {});
    return () => { current = false; };
  }, [api, attempt, settings]);
  useEffect(() => {
    let current = true;
    setConnection("connecting");
    void api.list().then((items) => {
      if (!current) return;
      setConversations((existing) => mergeConversations(existing, items));
      select((id) => id === undefined ? items[0]?.id ?? null : id);
      setConnection("live");
    }).catch((error: unknown) => {
      if (current) {
        setProblem(errorMessage(error));
        setConnection("reconnecting");
      }
    });
    return () => { current = false; };
  }, [api, attempt]);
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

  const current = thread.id === selected ? thread : emptyThread(selected);
  const selectedTitle = conversations.find(({ id }) => id === selected)?.title;
  const draftKey = selected ?? "new";
  const draft = drafts[draftKey] ?? "";
  // Stop targets the typed request first; a real-time turn is short and ends on its own.
  const pick = (lane: Run["lane"], status: Run["status"]) => current.runs.find((run) => run.lane === lane && run.status === status);
  const active = pick("normal", "running") ?? pick("normal", "queued") ?? pick("realtime", "running") ?? pick("realtime", "queued");
  const chronicle = [...current.runs].sort((left, right) => left.createdAt - right.createdAt);
  const empty = !chronicle.length && !current.messages.length;

  function updateDraft(text: string) {
    if (selection === undefined) select((id) => id ?? null);
    setDrafts((existing) => ({ ...existing, [draftKey]: text }));
  }

  function open(id: string | null) {
    if (!id) void api.watch(null).catch(() => {});
    select(id);
    setProblem("");
    composer.current?.focus();
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending || changingAccess || !draft.trim()) return;
    setProblem("");
    setSending(true);
    try {
      let id = selected;
      if (!id) {
        const title = draft.trim().replace(/\s+/g, " ").slice(0, 72);
        const created = await api.create(title);
        setConversations((items) => mergeConversations(items, [created]));
        setDrafts((items) => ({ ...items, [created.id]: draft, new: items.new === draft ? "" : items.new ?? "" }));
        id = created.id;
        select((currentId) => currentId ?? created.id);
      }
      const run = await api.send(id, draft);
      setDrafts((items) => items[id] === draft ? { ...items, [id]: "" } : items);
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

  async function decide(id: string, decision: ApprovalDecision) {
    try {
      const approval = await api.decide(id, decision);
      setThread((state) => recordApproval(state, approval));
    } catch (error) {
      throw new Error(errorMessage(error));
    }
  }

  const openLink = useCallback((url: string) => {
    void api.openLink(url).catch((error: unknown) => setProblem(errorMessage(error)));
  }, [api]);

  async function changeAccess(mode: WorkspaceStatus["codexSandbox"]) {
    setChangingAccess(true);
    try {
      setWorkspace(await api.setWorkspaceAccess(mode));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setChangingAccess(false);
    }
  }

  if (setup) {
    return <Setup api={api} initial={setup} finish={(saved, draft) => {
      setSetup(undefined);
      retry((count) => count + 1); // the provider may have changed, and the Codex workspace bar with it
      if (!draft) return;
      select(null);
      setDrafts((items) => ({ ...items, new: draft }));
      setTimeline(true);
      setTip(saved.provider);
    }} />;
  }

  return (
    <div className={`workspace ${timeline ? "workspace-with-timeline" : ""}`}>
      <aside className="sidebar" aria-label="Conversations">
        <div className="brand"><span className="brand-mark" aria-hidden="true" /><span>OpenDual</span></div>
        <button type="button" className="new-chat" onClick={() => open(null)}><Plus aria-hidden="true" />New conversation</button>
        <div className="sidebar-label">Conversations</div>
        <nav className="conversation-list" aria-label="Conversation history">
          {conversations.map((conversation) => (
            <button type="button" key={conversation.id} className="conversation-link" aria-current={selected === conversation.id ? "page" : undefined} onClick={() => open(conversation.id)}>
              <span title={conversation.title}>{conversation.title}</span><time dateTime={new Date(conversation.createdAt).toISOString()}>{dateFormat.format(conversation.createdAt)}</time>
            </button>
          ))}
        </nav>
        <footer className="sidebar-footer">
          <button type="button" className="settings-button" onClick={() => setSettings(true)}><SettingsIcon aria-hidden="true" />Settings</button>
          <span className="host-status" role="status"><span className={`dot ${connection === "live" ? "dot-green" : ""}`} />
            {connection === "live" ? "Running on this computer" : connection === "connecting" ? "Starting the local host" : "Reconnecting to the local host"}
          </span>
        </footer>
      </aside>

      <main className="chat">
        <header className="chat-heading">
          <h1 title={selectedTitle}>{selectedTitle ?? "New conversation"}</h1>
          <button type="button" className="icon-button" aria-label="Run timeline" title="Run timeline" aria-pressed={timeline}
            aria-controls={timeline ? "run-timeline" : undefined} onClick={() => setTimeline((open) => !open)}>
            <PanelRight aria-hidden="true" />
          </button>
        </header>
        <div className="transcript" ref={scroll} onScroll={(event) => {
          const box = event.currentTarget;
          following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 100;
        }}>
          {empty ? <div className="empty-view">
            <span className="brand-mark empty-mark" aria-hidden="true" />
            <h2>What are we working on?</h2>
            <p>It works on this computer, remembers what matters and asks before it acts</p>
            <div className="starters">
              {starters.map((text) => <button type="button" key={text} onClick={() => { updateDraft(text); composer.current?.focus(); }}>{text}<ArrowUpRight aria-hidden="true" /></button>)}
            </div>
          </div> : <div className="turns" aria-label="Conversation">
            {chronicle.map((run) => {
              const messages = current.messages.filter((message) => message.runId === run.id);
              const saved = messages.filter(({ role }) => role === "assistant");
              // While a run is going its live stream is the full picture; once finished, the saved messages are.
              const live = run.status !== "finished" ? current.drafts[run.id] : undefined;
              const answers = live ? [] : saved;
              const partial = live ?? (!saved.length ? current.drafts[run.id] : undefined);
              return <section className="turn" key={run.id}>
                {messages.filter(({ role }) => role === "user").map((message) => {
                  const automated = automatedRequest(run.origin, message.text);
                  return automated ? <p className="turn-status" key={message.id}>{automated}</p> : <Message key={message.id} message={message} openLink={openLink} />;
                })}
                {current.approvals.filter(({ runId }) => runId === run.id).map((approval) => <ApprovalCard key={approval.id} approval={approval} decide={decide} />)}
                {answers.map((message) => <Message key={message.id} message={message} openLink={openLink} />)}
                {partial && <Message message={{ role: "assistant", text: partial }} openLink={openLink} />}
                {run.status === "queued" && <p className="turn-status">Queued</p>}
                {run.status === "running" && !partial && !current.approvals.some((approval) => approval.runId === run.id && approval.status === "pending")
                  && <p className="turn-status"><span className="dot dot-green" />Working…</p>}
                {run.status === "finished" && run.outcome !== "done" && <p className="turn-status"><strong>{words(run.outcome ?? "Finished")}</strong>{run.error ? ` · ${run.error}` : ""}</p>}
              </section>;
            })}
          </div>}
        </div>

        <div className="compose-region">
          {problem && <div className="error-banner" role="alert"><span>{problem}</span>
            <button type="button" className="quiet-button" onClick={() => { setProblem(""); retry((count) => count + 1); }}>Retry</button>
          </div>}
          {tip && <div className="first-tip" role="note">
            <p>{tip === "codex" ? "Send it, and Codex does the task inside its own sandbox. The timeline on the right shows what happened."
              : "Send it. OpenDual asks before it saves anything: choose Approve on the card that appears. The timeline on the right shows each step."}</p>
            <button type="button" className="icon-button" aria-label="Dismiss tip" onClick={() => setTip(undefined)}><X aria-hidden="true" /></button>
          </div>}
          {workspace?.provider === "codex" && <div className="workspace-access">
            {workspace.path ? <button type="button" className="workspace-folder" title={workspace.path} onClick={() => {
              void api.openWorkspace().catch((error: unknown) => setProblem(errorMessage(error)));
            }}><FolderOpen aria-hidden="true" /><span>Open workspace</span></button> : <span>No workspace configured</span>}
            <select aria-label="Workspace access for new runs" value={workspace.codexSandbox} disabled={!workspace.path || changingAccess || sending}
              onChange={(event) => void changeAccess(event.target.value === "workspace-write" ? "workspace-write" : "read-only")}>
              <option value="read-only">Read only</option>
              <option value="workspace-write">Allow workspace edits</option>
            </select>
          </div>}
          <form className="composer" onSubmit={(event) => void send(event)}>
            <textarea ref={composer} aria-label="Message" aria-describedby="compose-hint" placeholder="Message OpenDual" rows={1} maxLength={16000} value={draft}
              onChange={(event) => updateDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }} />
            <div className="composer-toolbar">
              <span id="compose-hint" className="compose-hint"><kbd>Shift</kbd> + <kbd>Enter</kbd> for a new line</span>
              <div className="compose-actions">
                {active && <button type="button" className="button button-line" disabled={stopping} onClick={() => void stop(active)}><Square aria-hidden="true" />Stop</button>}
                <button type="submit" className="button send-button" disabled={!draft.trim() || sending || changingAccess}>{sending ? "Sending" : "Send"}<ArrowUp aria-hidden="true" /></button>
              </div>
            </div>
          </form>
        </div>
      </main>

      {timeline && <Timeline key={selected ?? "empty"} thread={current} close={() => setTimeline(false)} />}
      {settings && <SettingsDialog api={api} dismiss={() => setSettings(false)} />}
    </div>
  );
}

function Message({ message, openLink }: { message: Pick<TranscriptMessage, "role" | "text">; openLink: (url: string) => void }) {
  if (message.role === "user") {
    return <article className="message message-user" aria-label="You"><p className="message-text" dir="auto">{message.text}</p></article>;
  }
  return <article className="message message-assistant" aria-label="Assistant">
    <p className="message-author"><span className="brand-mark reply-mark" aria-hidden="true" />OpenDual</p>
    <MessageMarkdown text={message.text} openLink={openLink} />
  </article>;
}
