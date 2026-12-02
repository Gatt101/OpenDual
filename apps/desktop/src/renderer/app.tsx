import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ApprovalDecision, Conversation, Run, TranscriptMessage } from "@opendual/protocol";
import type { DesktopApi, FeedState } from "../shared/bridge.ts";
import { ApprovalCard, words } from "./approval.tsx";
import { SettingsDialog } from "./settings.tsx";
import { emptyThread, mergeConversations, mergeThread, receiveEvent, recordApproval, recordRun } from "@opendual/conversation";
import { Timeline } from "./timeline.tsx";

const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const starters = ["What time is it?", "Save a note to follow up tomorrow."];
const errorMessage = (error: unknown) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")
  : "OpenDual could not complete that request.";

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
  const [attempt, retry] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const following = useRef(true);

  useEffect(() => {
    api.ready();
  }, [api]);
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

  const current = thread.id === selected ? thread : emptyThread(selected);
  const selectedTitle = conversations.find(({ id }) => id === selected)?.title;
  const draftKey = selected ?? "new";
  const draft = drafts[draftKey] ?? "";
  const active = current.runs.find(({ status }) => status === "running") ?? current.runs.find(({ status }) => status === "queued");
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
    if (sending || !draft.trim()) return;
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

  return (
    <div className={`workspace ${timeline ? "workspace-with-timeline" : ""}`}>
      <aside className="sidebar" aria-label="Conversations">
        <div className="brand"><span className="brand-mark" aria-hidden="true" /><span>OpenDual</span></div>
        <button type="button" className="new-chat" onClick={() => open(null)}><span aria-hidden="true">+</span>New conversation</button>
        <div className="sidebar-label">Conversations</div>
        <nav className="conversation-list" aria-label="Conversation history">
          {conversations.map((conversation) => (
            <button type="button" key={conversation.id} className="conversation-link" aria-current={selected === conversation.id ? "page" : undefined} onClick={() => open(conversation.id)}>
              <span>{conversation.title}</span><time>{dateFormat.format(conversation.createdAt)}</time>
            </button>
          ))}
        </nav>
        <footer className="sidebar-footer">
          <button type="button" className="settings-button" onClick={() => setSettings(true)}><span aria-hidden="true">⚙</span>Settings</button>
          <span className="host-status" role="status"><span className={`dot ${connection === "live" ? "dot-green" : ""}`} />
            {connection === "live" ? "Local host connected" : connection === "connecting" ? "Connecting to local host" : "Reconnecting"}
          </span>
        </footer>
      </aside>

      <main className="chat">
        <header className="chat-heading">
          <h1>{selectedTitle ?? "New conversation"}</h1>
          {!timeline && <button type="button" className="button button-line" onClick={() => setTimeline(true)}>Run timeline</button>}
        </header>
        <div className="transcript" ref={scroll} onScroll={(event) => {
          const box = event.currentTarget;
          following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 100;
        }}>
          {empty ? <div className="empty-view">
            <span className="brand-mark empty-mark" aria-hidden="true" />
            <h2>What are we<br />working on?</h2>
            <div className="starters">
              {starters.map((text) => <button type="button" key={text} onClick={() => { updateDraft(text); composer.current?.focus(); }}>{text}<span aria-hidden="true">↗</span></button>)}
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
                {messages.filter(({ role }) => role === "user").map((message) => <Message key={message.id} message={message} />)}
                {current.approvals.filter(({ runId }) => runId === run.id).map((approval) => <ApprovalCard key={approval.id} approval={approval} decide={decide} />)}
                {answers.map((message) => <Message key={message.id} message={message} />)}
                {partial && <Message message={{ role: "assistant", text: partial }} />}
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
          <form className="composer" onSubmit={(event) => void send(event)}>
            <textarea ref={composer} aria-label="Message OpenDual" placeholder="Message OpenDual…" rows={2} maxLength={16000} value={draft}
              onChange={(event) => updateDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }} />
            <div className="compose-actions">
              {active && <button type="button" className="button button-line" disabled={stopping} onClick={() => void stop(active)}>Stop</button>}
              <button type="submit" className="button button-dark" disabled={!draft.trim() || sending}>{sending ? "Sending…" : "Send"}<span aria-hidden="true">↑</span></button>
            </div>
          </form>
        </div>
      </main>

      {timeline && <Timeline key={selected ?? "empty"} thread={current} close={() => setTimeline(false)} />}
      {settings && <SettingsDialog api={api} dismiss={() => setSettings(false)} />}
    </div>
  );
}

function Message({ message }: { message: Pick<TranscriptMessage, "role" | "text"> }) {
  return <article className={`message message-${message.role}`}>
    <p className="message-author">{message.role === "user" ? "You" : "OpenDual"}</p>
    <p className="message-text">{message.text}</p>
  </article>;
}
