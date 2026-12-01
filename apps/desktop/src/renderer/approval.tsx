import { useEffect, useState } from "react";
import type { Approval, ApprovalDecision } from "@opendual/protocol";

export function words(value: string): string {
  const text = value.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function approvalInput(value: unknown): string {
  return JSON.stringify(value ?? null, null, 2).replace(/\p{Bidi_Control}/gu, (character) =>
    "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

export function ApprovalCard({ approval, decide }: {
  approval: Approval;
  decide: (id: string, decision: ApprovalDecision) => Promise<void>;
}) {
  const [now, setNow] = useState(Date.now);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = approval.status === "pending";
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [pending]);
  const seconds = Math.max(0, Math.ceil((approval.expiresAt - now) / 1000));
  const countdown = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  async function answer(decision: ApprovalDecision) {
    setSaving(true);
    setError("");
    try {
      await decide(approval.id, decision);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The decision could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={`approval ${pending ? "approval-pending" : ""}`} aria-label={pending ? "Approval requested" : "Approval record"}>
      <div className="approval-heading">
        <div><span className="kind">{pending ? "Approval requested" : words(approval.status)}</span><h3>{words(approval.tool)}</h3></div>
        <span className="action-tag">{words(approval.actionClass)}</span>
      </div>
      <pre dir="ltr">{approvalInput(approval.input)}</pre>
      {pending && <div className="approval-actions">
        <span className="timer">{seconds ? `Expires in ${countdown}` : "Expiring"}</span>
        <button type="button" className="button button-line" disabled={saving || !seconds} onClick={() => void answer("reject")}>Reject</button>
        <button type="button" className="button button-green" disabled={saving || !seconds} onClick={() => void answer("approve")}>Approve</button>
      </div>}
      {error && <p className="inline-error" role="alert">{error}</p>}
    </section>
  );
}
