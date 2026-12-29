import { Fragment, useState } from "react";
import { counterpartProposalSchema, PROPOSE_COUNTERPART, traitLines, type Approval, type ApprovalDecision, type CounterpartChoice, type CounterpartProfile, type CounterpartProposal } from "@opendual/protocol";
import { describeCron, proposalFacts } from "@opendual/conversation";
import type { DesktopApi } from "../shared/bridge.ts";
import { AbilityPicker, type Grants } from "./abilities.tsx";
import { appName } from "./app-name.ts";

/** The Dual an approval proposes, or undefined when it asks for something else. */
export function proposalOf(approval: Approval): CounterpartProposal | undefined {
  return approval.tool === PROPOSE_COUNTERPART ? counterpartProposalSchema.safeParse(approval.input).data : undefined;
}

/** What the owner's answer carries: only what they turned on. */
export function choiceOf(name: string, role: string, grants: Grants, folder: string | null): CounterpartChoice {
  return {
    name: name.trim(), role: role.trim(),
    ...(folder && grants.access !== "none" && { workspace: { root: folder, access: grants.access } }),
    ...(grants.web && { web: true }), ...(grants.apps.length > 0 && { apps: grants.apps }), ...(grants.servers.length > 0 && { servers: grants.servers }),
  };
}

/** What the Dual thinks the new one needs, in words. */
function suggestedAccess({ files, web, apps }: CounterpartProposal["access"]): string {
  return [
    ...apps.map(appName), ...(files === "none" ? [] : ["read and save project files"]), ...(web ? ["the web"] : []),
  ].join(", ");
}

/** A Dual proposed in chat, as it will be. Every access starts off, whatever was suggested. */
export function ProposalBody({ api, proposal, pending, choice, folder, others, saving, expired, answer, open }: {
  api: DesktopApi;
  proposal: CounterpartProposal;
  pending: boolean;
  /** What the owner chose, once approved. */
  choice?: CounterpartChoice;
  folder: string | null;
  others: CounterpartProfile[];
  saving: boolean;
  expired: boolean;
  answer: (decision: ApprovalDecision, choice?: CounterpartChoice) => void;
  /** Goes to the new Dual's first chat, once it exists. */
  open?: () => void;
}) {
  const [name, setName] = useState(proposal.name);
  const [role, setRole] = useState(proposal.role);
  const [grants, setGrants] = useState<Grants>({ access: "none", web: false, apps: [], servers: [] });
  const suggested = suggestedAccess(proposal.access);
  const none = grants.access === "none" && !grants.web && !grants.apps.length && !grants.servers.length;
  const given = choice && [
    ...(choice.apps ?? []).map(({ app, label }) => `${appName(app)}${label ? ` (${label})` : ""}`),
    ...(choice.workspace ? ["read and save project files"] : []),
    ...(choice.web ? ["the web"] : []), ...(choice.servers ?? []).map((server) => server.name),
  ].join(", ");

  return <div className="proposal">
    {pending && <div className="proposal-fields">
      <label>Name<input value={name} maxLength={80} disabled={saving} onChange={(event) => setName(event.target.value)} /></label>
      <label>Role<input value={role} maxLength={80} disabled={saving} onChange={(event) => setRole(event.target.value)} /></label>
    </div>}
    <dl className="wizard-review">
      {!pending && <><dt>Name</dt><dd>{choice?.name ?? proposal.name} · {choice?.role ?? proposal.role}</dd></>}
      {proposalFacts(proposal).map(({ label, text }) => <Fragment key={label}><dt>{label}</dt><dd>{text}</dd></Fragment>)}
      <dt>Handles</dt><dd><ul>{proposal.responsibilities.map((item, index) => <li key={index}>{item}</li>)}</ul></dd>
      <dt>Also</dt><dd>{[proposal.style, ...traitLines(proposal.traits)].join(" ")}</dd>
      {proposal.routines.length > 0 && <><dt>Automations</dt><dd><ul>{proposal.routines.map((routine, index) =>
        <li key={index}><strong>{routine.name}</strong> ({describeCron(routine.cron)}): {routine.prompt}</li>)}</ul>Created paused. Turn them on in Automations.</dd></>}
      {choice && <><dt>Can use</dt><dd>{given || "Nothing yet. Turn things on in its Abilities."}</dd></>}
    </dl>
    {pending && <>
      <h4>What it can use</h4>
      <p className="settings-note">{suggested ? `Suggested: ${suggested}. ` : ""}Everything is off until you turn it on. What you turn on runs automatically, including actions that send or change things.</p>
      <AbilityPicker api={api} name={name.trim() || "it"} folder={folder} grants={grants} disabled={saving}
        change={(next) => setGrants((current) => ({ ...current, ...next }))} suggested={proposal.access.apps} others={others} />
      <div className="approval-actions">
        <button type="button" className="button button-line" disabled={saving || expired} onClick={() => answer("reject")}>Not now</button>
        <button type="button" className="button button-primary" disabled={saving || expired || !name.trim() || !role.trim()}
          onClick={() => answer("approve", choiceOf(name, role, grants, folder))}>{saving ? "Creating" : none ? "Create without access" : "Create"}</button>
      </div>
    </>}
    {!pending && choice && open && <div className="approval-actions"><button type="button" className="button button-primary" onClick={open}>Open {choice.name}</button></div>}
  </div>;
}
