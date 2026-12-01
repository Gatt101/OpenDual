import { useState } from "react";
import type { Run, StreamEvent } from "@opendual/protocol";
import { words } from "./approval.tsx";
import type { Thread } from "./thread.ts";

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function timelineRow(event: StreamEvent): { title: string; detail?: string; tone?: string } | undefined {
  const { data } = event;
  if (data.type === "run.updated") {
    if (data.run.status === "queued") return { title: "Message queued" };
    if (data.run.status === "finished") return { title: words(data.run.outcome ?? "Finished"), detail: data.run.error ?? undefined, tone: data.run.outcome === "done" ? "good" : "warn" };
  }
  if (data.type !== "harness.event") return;
  const item = data.event;
  switch (item.type) {
    case "run.started": return { title: "Run started", detail: item.provider };
    case "tool.call": return { title: words(item.tool), detail: "Tool requested" };
    case "tool.result": return { title: words(item.tool), detail: item.isError ? "Tool returned an error" : "Tool finished", tone: item.isError ? "warn" : undefined };
    case "policy.decision": return { title: words(item.result), detail: `${words(item.tool)} · ${words(item.actionClass)}`, tone: item.result === "approved" || item.result === "allowed" ? "good" : "warn" };
    case "guard.tripped": return { title: words(item.guard), detail: item.detail, tone: "warn" };
    default: return;
  }
}

export function Timeline({ thread, close }: { thread: Thread; close: () => void }) {
  const [selection, select] = useState<string | null>(null);
  const run = thread.runs.find(({ id }) => id === selection) ?? thread.runs.at(-1);
  const rows = thread.events.flatMap((event) => {
    if (event.runId !== run?.id) return [];
    const row = timelineRow(event);
    return row ? [{ ...row, seq: event.seq, at: event.at }] : [];
  });
  return (
    <aside className="timeline" aria-label="Run timeline">
      <header className="timeline-heading"><h2>Run timeline</h2><button type="button" className="icon-button" aria-label="Hide run timeline" onClick={close}>×</button></header>
      {run ? <>
        <label className="run-select"><span className="sr-only">Run</span>
          <select value={selection ?? ""} onChange={(event) => select(event.target.value || null)}>
            <option value="">Latest run</option>
            {[...thread.runs].reverse().map((item) => <option key={item.id} value={item.id}>{runLabel(item)}</option>)}
          </select>
        </label>
        <div className="run-summary"><span className={`dot ${run.outcome === "done" || run.status === "running" ? "dot-green" : ""}`} />{words(run.outcome ?? run.status)}</div>
        <ol className="timeline-list">
          {rows.map((row) => <li key={row.seq} data-tone={row.tone}>
            <span className="track-dot" aria-hidden="true" />
            <div><h3>{row.title}</h3>{row.detail && <p>{row.detail}</p>}<time>{timeFormat.format(row.at)}</time></div>
          </li>)}
        </ol>
      </> : <p className="timeline-empty">Tool calls, decisions and outcomes appear here as a run progresses.</p>}
    </aside>
  );
}

function runLabel(run: Run): string {
  return `${timeFormat.format(run.createdAt)} · ${words(run.outcome ?? run.status)}`;
}
