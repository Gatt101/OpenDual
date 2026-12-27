import { Gauge } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { keepLimits, limitName, resetText, tokensText, usageLow, usageRows } from "@opendual/conversation";
import type { ServiceUsage } from "@opendual/protocol";
import type { DesktopApi } from "../shared/bridge.ts";
import { errorText } from "../shared/model-setup.ts";
import { totalOf } from "../shared/spending.ts";
import { Logo } from "./logo.tsx";
import { SkeletonRows } from "./skeleton.tsx";
import { costText } from "./spending.tsx";

/** How much of each limit is left, as bars that run down. */
function Limits({ usage, now }: { usage: ServiceUsage; now: number }) {
  return <div className="usage-limits">{usage.limits.map((limit, index) => {
    const name = limitName(limit.minutes);
    const left = 100 - Math.round(limit.usedPercent);
    return <div className="usage-limit" key={index}>
      <p><span>{name}</span><span>{left}% left</span></p>
      <div className={`usage-bar ${left <= 20 ? "usage-bar-low" : ""}`} role="meter" aria-label={`${name}, ${usage.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={left} aria-valuetext={`${left}% left`}><span style={{ width: `${left}%` }} /></div>
      {limit.resetsAt !== null && <small>{resetText(limit.resetsAt, now)}</small>}
    </div>;
  })}</div>;
}

/** One service: its limits as bars, its credits, and what OpenDual used of it. */
export function UsageCard({ usage, now }: { usage: ServiceUsage; now: number }) {
  return <article className="usage-card">
    <div className="usage-head"><Logo id={usage.id} name={usage.name} /><strong>{usage.name}</strong></div>
    {usage.limits.length > 0 && <Limits usage={usage} now={now} />}
    {usage.amounts.length > 0 && <dl className="usage-amounts">{usage.amounts.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
    {usage.note && <p className="settings-note">{usage.note}</p>}
    <p className="settings-note">OpenDual: {tokensText(usage.tokens)}</p>
  </article>;
}

/** One service in the list the button opens: bars for a plan, else its credits or what was used today. */
function UsageItem({ usage, cost, here }: { usage: ServiceUsage; cost?: string; here?: boolean }) {
  const now = Date.now();
  return <li>
    <div className="usage-head"><Logo id={usage.id} name={usage.name} /><strong>{usage.name}</strong>{here && <small>This chat</small>}</div>
    {usage.limits.length ? <Limits usage={usage} now={now} />
      : <dl className="usage-amounts">{usageRows(usage, now, cost).map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
    {!usage.limits.length && !usage.amounts.length && usage.note && <p className="settings-note">{usage.note}</p>}
  </li>;
}

/**
 * A button beside the message box that opens what is left: first of the service this chat uses, then of every other one.
 * `others` is undefined until they are read, which `load` does each time it opens.
 */
export function UsageNow({ usage, cost, others, problem, load, open }: {
  usage: ServiceUsage; cost?: string; others?: ServiceUsage[]; problem?: boolean; load?: () => void; open: () => void;
}) {
  const id = useId();
  const low = usageLow(usage);
  return <>
    <button type="button" className={`icon-button composer-usage ${low ? "composer-usage-low" : ""}`} popoverTarget={id} title="Usage" aria-label={low ? "Usage, running low" : "Usage"}><Gauge aria-hidden="true" /></button>
    <div id={id} popover="auto" className="usage-popover" role="group" aria-label="Usage" onToggle={(event) => { if (event.newState === "open") load?.(); }}>
      <ul>
        <UsageItem usage={usage} {...(cost && { cost })} here />
        {others?.filter(({ id: other }) => other !== usage.id).map((item) => <UsageItem key={item.id} usage={item} />)}
      </ul>
      {problem ? <p className="settings-note" role="status">{others ? "Could not refresh, so these numbers may be old." : "Could not load your other services."}</p>
        : !others && <SkeletonRows rows={1} compact label="Loading your other services" />}
      <button type="button" className="link-button" popoverTarget={id} popoverTargetAction="hide" onClick={open}>See all usage</button>
    </div>
  </>;
}

const USAGE_MS = 5 * 60_000;
/** Reads one service's usage when a chat opens, when its work starts or ends, and every few minutes while the window shows. */
export function ComposerUsage({ api, service, working, open }: { api: DesktopApi; service: string; working: boolean; open: () => void }) {
  const [shown, setShown] = useState<{ usage: ServiceUsage; cost?: string }>();
  const [all, setAll] = useState<{ others?: ServiceUsage[]; problem?: boolean }>({});
  useEffect(() => {
    let current = true;
    const read = async () => {
      const usage = (await api.serviceUsage(service))?.find(({ id }) => id === service);
      if (!usage) return;
      const { days, rows } = usage.limits.length ? { days: [], rows: [] } : await api.spending();
      const today = totalOf(rows.filter((row) => row.day === days.at(-1) && (row.service ?? row.provider) === service));
      if (current) setShown((last) => ({ usage: keepLimits(last?.usage, usage, Date.now()), ...(today.cost > 0 && { cost: costText(today) }) }));
    };
    // A read that fails keeps the last numbers for this service; the Usage page says what went wrong.
    const attempt = () => void read().catch(() => {});
    attempt();
    const timer = setInterval(() => { if (!document.hidden) attempt(); }, USAGE_MS);
    return () => { current = false; clearInterval(timer); };
  }, [api, service, working]);
  // Asked only when the owner opens it: each service is one more request to someone's server. The last answer shows meanwhile.
  const load = () => void api.serviceUsage().then((items) => {
    setAll({ others: items ?? [] });
    const mine = items?.find(({ id }) => id === service);
    if (mine) setShown((last) => last?.usage.id === service ? { ...last, usage: keepLimits(last.usage, mine, Date.now()) } : last);
  }).catch(() => setAll((last) => ({ ...last, problem: true })));
  return shown?.usage.id === service ? <UsageNow {...shown} {...all} load={load} open={open} /> : null;
}

/** What is left of every AI service that is set up, read when the page opens and on Refresh. */
export function UsageSection({ api }: { api: DesktopApi }) {
  const [usage, setUsage] = useState<ServiceUsage[] | null>();
  const [problem, setProblem] = useState("");
  const [asked, setAsked] = useState(0);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let current = true;
    setBusy(true);
    setProblem("");
    void api.serviceUsage().then((items) => { if (current) setUsage(items); })
      .catch((error: unknown) => { if (current) setProblem(errorText(error, "Could not load usage.")); })
      .finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [api, asked]);
  return <fieldset>
    <legend>What is left</legend>
    {problem && <p role="alert" className="inline-error">{problem}</p>}
    {usage === undefined && !problem && <SkeletonRows rows={2} label="Loading usage" />}
    {usage === null && <p className="key-state">This server is older than the app, so it cannot show usage. Update OpenDual there.</p>}
    {usage?.map((item) => <UsageCard key={item.id} usage={item} now={Date.now()} />)}
    {usage?.some(({ limits }) => limits.length) && <p className="settings-note">A plan's limits count everything you use it for, not only OpenDual.</p>}
    {usage !== null && <button type="button" className="button button-line" disabled={busy} onClick={() => setAsked((times) => times + 1)}>{busy ? "Checking…" : "Refresh"}</button>}
  </fieldset>;
}
