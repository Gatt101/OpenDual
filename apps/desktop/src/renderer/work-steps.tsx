import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, CircleAlert, CircleCheck, Images, LoaderCircle, ShieldQuestion } from "lucide-react";
import type { StreamEvent } from "@opendual/protocol";
import { groupSteps, stepsSummary, workSteps } from "@opendual/conversation";

/** Extract an internal account alias (`gmail_name-name`) when details are opened. */
function stepAlias(label: string): string | undefined {
  return label.match(/(?:\[|\(|\bin\s+)([a-z0-9]+_[a-z0-9-]+)(?:\]|\)|\b)/i)?.[1];
}

/** Whether it did something in its browser, which has pictures. */
export const hasReplay = (events: readonly StreamEvent[], runId: string): boolean => events.some(({ runId: owner, data }) =>
  owner === runId && data.type === "harness.event" && data.event.type === "tool.call" && /^browser_(?:open|click|type|select|move|confirm)$/.test(data.event.tool));

const icons = { running: LoaderCircle, done: CircleCheck, failed: CircleAlert, asking: ShieldQuestion, declined: CircleAlert };

export function WorkSteps({ events, runId, live, waiting, folded = false, replay, notes }: {
  events: readonly StreamEvent[]; runId: string; live: boolean; waiting: boolean; replay?: () => void;
  /** Stays one line while it works, until opened. */
  folded?: boolean;
  /** What it wrote between its steps, once the reply shows only the answer. */
  notes?: ReactNode;
}) {
  const steps = workSteps(events, runId, waiting);
  const grouped = groupSteps(steps);
  const [open, setOpen] = useState(live && !folded);
  useEffect(() => {
    if (!live) setOpen(false);
  }, [live]);
  if (!steps.length) return null;
  return (
    <section className="work-steps" aria-label="Work steps">
      <button type="button" className="work-summary" data-live={live ? "true" : undefined} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {live ? <LoaderCircle className="spin" aria-hidden="true" /> : <CircleCheck aria-hidden="true" />}
        <span>{live ? "Working" : "Worked through"} {stepsSummary(steps)}</span>
        <ChevronDown className={open ? "flip" : undefined} aria-hidden="true" />
      </button>
      {replay && !live && hasReplay(events, runId) && <button type="button" className="work-summary" onClick={replay}><Images aria-hidden="true" /><span>Replay</span></button>}
      {open && notes && <div className="work-notes">{notes}</div>}
      {open && <ol>
        {grouped.map((step) => {
          const Icon = icons[step.state];
          const text = step.count > 1 ? `${step.label}, ${step.count} times` : step.label;
          const alias = stepAlias(step.rawLabel);
          return <li key={step.id} data-state={step.state}>
            <Icon className={step.state === "running" ? "spin" : undefined} aria-hidden="true" />
            <span>{text}{alias && <small className="step-alias"> · {alias}</small>}</span>
            {step.detail && <em>{step.detail}</em>}
          </li>;
        })}
      </ol>}
    </section>
  );
}
