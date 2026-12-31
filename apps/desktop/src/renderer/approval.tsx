import { useEffect, useState } from "react";
import { ChevronDown, CircleAlert, ShieldCheck } from "lucide-react";
import { ALLOW_ALL_NOTE, approvalApp, approvalFields, approvalPreview, approvalRecord, approvalShort, approvalTitle, isSettled, timeLeft } from "@opendual/conversation";
import type { Approval, ApprovalDecision, CounterpartChoice, CounterpartProfile } from "@opendual/protocol";
import type { DesktopApi } from "../shared/bridge.ts";
import { accountName } from "./app-name.ts";
import { ProposalBody, proposalOf } from "./proposal.tsx";
import { folderOf } from "./standing.tsx";

export function ApprovalCard({ approval, simple = false, decide, allow, browse, apps, who, creating }: {
  approval: Approval;
  /** Only yes or no to this one thing, without the choices that also cover later ones. */
  simple?: boolean;
  /** Names the asker when the approval predates counterpart names. */
  who?: string;
  decide: (id: string, decision: ApprovalDecision, choice?: CounterpartChoice) => Promise<void>;
  /** Lets the asker save in a folder without asking from now on. */
  allow?: (counterpartId: string, folder: string) => Promise<void>;
  /** Opens the asker's browser with the owner in control, for a card that needs them there. */
  browse?: () => Promise<void>;
  /** Reads the connected accounts, to say which one is used when its name does not. */
  apps?: DesktopApi["apps"];
  /** What a card that proposes a new Dual needs: what can be granted, and how to open the Dual once it exists. */
  creating?: { api: DesktopApi; folder: string | null; others: CounterpartProfile[]; open: (id: string, firstTask: string) => void };
}) {
  const [now, setNow] = useState(Date.now);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  /** Allowing everything says what that means first. */
  const [sure, setSure] = useState(false);
  const pending = approval.status === "pending";
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [pending]);
  const app = approvalApp(approval);
  const accountId = pending ? app?.accountId : undefined;
  const [account, setAccount] = useState<string>();
  useEffect(() => {
    if (!accountId || !apps) return;
    let current = true;
    // Without an answer the card keeps the end of the account's id.
    void apps().then(({ connections }) => {
      const found = connections.find(({ id }) => id === accountId);
      if (current && found) setAccount(accountName(found));
    }).catch(() => {});
    return () => { current = false; };
  }, [accountId, apps]);
  const seconds = Math.max(0, Math.ceil((approval.expiresAt - now) / 1000));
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
  const fields = approvalFields(approval, account);
  const details = fields ? <dl className="approval-fields">{fields.map(({ label, text }, index) => <div key={index}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
    : <pre dir="ltr" className={preview.kind === "diff" ? "approval-diff" : undefined}>
      {preview.lines.map((line, index) => <span key={index} data-added={preview.kind === "diff" && index > 0 ? "" : undefined}>{line}{"\n"}</span>)}
      {preview.more > 0 && <span className="approval-more">… {preview.more} more lines</span>}
    </pre>;
  const timer = pending && <span className="timer" title="Time left to answer" data-soon={seconds < 60 ? "" : undefined}>{seconds ? timeLeft(seconds) : "Expiring"}</span>;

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

  if (proposal && creating) return (
    <section className={`approval ${pending ? "approval-pending" : ""}`} aria-label={pending ? "Approval requested" : "Approval record"}>
      <div className="approval-heading">
        <h3>{pending ? approvalTitle(approval, who) : approvalRecord(approval, who)}</h3>
        {timer}
      </div>
      <ProposalBody api={creating.api} proposal={proposal} pending={pending} choice={approval.choice} folder={creating.folder} others={creating.others}
        saving={saving} expired={!seconds} answer={(decision, choice) => void answer(decision, choice)} open={() => creating.open(approval.id, proposal.firstTask)} />
      {said}
    </section>
  );

  const off = saving || !seconds;
  const { ask, line, command } = approvalShort(approval, who, account);
  return (
    <section className="approval approval-pending" aria-label="Approval requested">
      <div className="approval-heading"><h3>{ask}</h3>{timer}</div>
      {line && <p className="approval-line" data-command={command ? "" : undefined} dir={command ? "ltr" : undefined}>{line}</p>}
      {approval.actionClass === "commitment" && <p className="settings-note">The bot wrote this. Check that it is right.</p>}
      {sure && <p className="settings-note" role="status">{ALLOW_ALL_NOTE}</p>}
      <details className="approval-more-info">
        <summary>Details<ChevronDown aria-hidden="true" /></summary>
        {details}
      </details>
      <div className="approval-actions">
        {sure ? <>
          <button type="button" className="button button-line" disabled={saving} onClick={() => setSure(false)}>Back</button>
          <button type="button" className="button button-primary" disabled={off} onClick={() => void answer("approve_chat")}>Yes, allow all</button>
        </> : <>
          <button type="button" className="button button-quiet" disabled={off} onClick={() => void answer("reject")}>Deny</button>
          {signIn && browse && <button type="button" className="button button-line" disabled={off} onClick={() => {
            setError("");
            void browse().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "The browser could not be opened."));
          }}>Open browser</button>}
          {!simple && approval.forChat && <button type="button" className="button button-line" disabled={off} onClick={() => setSure(true)}>Allow all for this session</button>}
          {!simple && folder && <button type="button" className="button button-line" disabled={off} title={`For 30 days, up to 10 saves a day in ${folder}`}
            onClick={() => void always()}>Always allow in {folder}</button>}
          <button type="button" className="button button-primary" disabled={off} onClick={() => void answer("approve")}>{signIn ? "Done" : "Allow once"}</button>
        </>}
      </div>
      {said}
    </section>
  );
}
