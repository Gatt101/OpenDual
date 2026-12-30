import { useEffect, useState } from "react";
import { ChevronDown, CircleAlert, ShieldCheck } from "lucide-react";
import { ALLOW_ALL_NOTE, approvalPreview, approvalRecord, approvalTitle, isSettled, timeLeft, words } from "@opendual/conversation";
import type { Approval, ApprovalDecision, CounterpartChoice, CounterpartProfile } from "@opendual/protocol";
import type { DesktopApi } from "../shared/bridge.ts";
import { ProposalBody, proposalOf } from "./proposal.tsx";
import { folderOf } from "./standing.tsx";

export function ApprovalCard({ approval, decide, allow, browse, who, creating }: {
  approval: Approval;
  /** Names the asker when the approval predates counterpart names. */
  who?: string;
  decide: (id: string, decision: ApprovalDecision, choice?: CounterpartChoice) => Promise<void>;
  /** Lets the asker save in a folder without asking from now on. */
  allow?: (counterpartId: string, folder: string) => Promise<void>;
  /** Opens the asker's browser with the owner in control, for a card that needs them there. */
  browse?: () => Promise<void>;
  /** What a card that proposes a new Dual needs: what can be granted, and how to open the Dual once it exists. */
  creating?: { api: DesktopApi; folder: string | null; others: CounterpartProfile[]; open: (id: string, firstTask: string) => void };
}) {
  const [now, setNow] = useState(Date.now);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const pending = approval.status === "pending";
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [pending]);
  const seconds = Math.max(0, Math.ceil((approval.expiresAt - now) / 1000));
  const countdown = timeLeft(seconds);
  const preview = approvalPreview(approval);
  const signIn = approval.tool === "browser_sign_in";

  const proposal = creating && proposalOf(approval);
  const asker = approval.counterpart;
  const folder = allow && asker && approval.tool === "write_file" ? folderOf(approval.input) : undefined;

  /** Approves this save, then allows the folder. The save stands even if allowing the folder fails. */
  async function always() {
    if (!await answer("approve") || !allow || !asker || !folder) return;
    try {
      await allow(asker.id, folder);
      setNote(`${asker.name} can save in ${folder} without asking for 30 days. You can change this in Abilities.`);
    } catch (cause) {
      setError(`This save was approved, but the folder was not allowed. ${cause instanceof Error ? cause.message : ""}`);
    }
  }

  async function answer(decision: ApprovalDecision, choice?: CounterpartChoice): Promise<boolean> {
    setSaving(true);
    setError("");
    try {
      await decide(approval.id, decision, choice);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The decision could not be saved.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  const said = <>
    {note && <p className="settings-note" role="status">{note}</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </>;
  const details = <pre dir="ltr" className={preview.kind === "diff" ? "approval-diff" : undefined}>
    {preview.lines.map((line, index) => <span key={index} data-added={preview.kind === "diff" && index > 0 ? "" : undefined}>{line}{"\n"}</span>)}
    {preview.more > 0 && <span className="approval-more">… {preview.more} more lines</span>}
  </pre>;

  if (isSettled(approval)) {
    const Icon = approval.status === "approved" ? ShieldCheck : CircleAlert;
    return <section className="approval-record" aria-label="Approval record">
      <details>
        <summary className="work-summary"><Icon aria-hidden="true" /><span>{approvalRecord(approval, who)}</span><ChevronDown aria-hidden="true" /></summary>
        {details}
      </details>
      {said}
    </section>;
  }

  return (
    <section className={`approval ${pending ? "approval-pending" : ""}`} aria-label={pending ? "Approval requested" : "Approval record"}>
      <div className="approval-heading">
        {pending && <span className="dot" aria-hidden="true" />}
        <h3>{pending ? approvalTitle(approval, who) : `${words(approval.status)}: ${approvalTitle(approval, who).replace(" wants to ", " asked to ")}`}</h3>
        {approval.tool === "write_file" && approval.counterpart?.workspace && <span className="approval-place" title={approval.counterpart.workspace}>{approval.counterpart.workspace}</span>}
        {proposal ? pending && <span className="timer">{seconds ? `Expires in ${countdown}` : "Expiring"}</span> : <span className="action-tag">{words(approval.actionClass)}</span>}
      </div>
      {approval.actionClass === "commitment" && <p className="settings-note">The commitment details are written by the assistant. Check that the arguments do what they describe.</p>}
      {proposal && creating ? <ProposalBody api={creating.api} proposal={proposal} pending={pending} choice={approval.choice} folder={creating.folder} others={creating.others}
        saving={saving} expired={!seconds} answer={(decision, choice) => void answer(decision, choice)} open={() => creating.open(approval.id, proposal.firstTask)} /> : <>{details}
      {pending && approval.forChat && <div className="approval-all">
        <button type="button" className="button button-line" disabled={saving || !seconds} aria-describedby={`all-${approval.id}`} onClick={() => void answer("approve_chat")}>Allow all for this session</button>
        <p className="settings-note" id={`all-${approval.id}`}>{ALLOW_ALL_NOTE}</p>
      </div>}
      {pending && <div className="approval-actions">
        <span className="timer">{seconds ? `Expires in ${countdown}` : "Expiring"}</span>
        <button type="button" className="button button-line" disabled={saving || !seconds} onClick={() => void answer("reject")}>No</button>
        {signIn && browse && <button type="button" className="button button-line" disabled={saving || !seconds} onClick={() => {
          setError("");
          void browse().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "The browser could not be opened."));
        }}>Open browser</button>}
        {folder && <button type="button" className="button button-line" disabled={saving || !seconds} title={`For 30 days, up to 10 saves a day in ${folder}`}
          onClick={() => void always()}>Approve and always allow in {folder}</button>}
        <button type="button" className="button button-primary" disabled={saving || !seconds} onClick={() => void answer("approve")}>{signIn ? "Done" : "Allow only for this command"}</button>
      </div>}</>}
      {said}
    </section>
  );
}
