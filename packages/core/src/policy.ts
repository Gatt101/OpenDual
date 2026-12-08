import { whenAborted } from "./guards.ts";
import type { ActionClass, Decision } from "./types.ts";

export interface ApprovalRequest {
  tool: string;
  actionClass: ActionClass;
  input: unknown;
  /** The tool asks before every call, whatever the policy allows. */
  alwaysAsk?: boolean;
  signal: AbortSignal;
}

/** Asks the owner. Resolves true to approve, false to reject. The harness enforces the timeout. */
export type Approver = (request: ApprovalRequest) => Promise<boolean>;

export interface Policy {
  classes: Record<ActionClass, Decision>;
  /** Per-tool decisions win over the class decision. */
  tools?: Record<string, Decision>;
  approvalTimeoutMs: number;
}

export const DEFAULT_POLICY: Policy = {
  classes: { read: "allow", write: "ask", external: "ask", commitment: "ask" },
  approvalTimeoutMs: 120_000,
};

export function decide(policy: Policy, tool: string, actionClass: ActionClass, alwaysAsk = false): Decision {
  const decision = (policy.tools && Object.hasOwn(policy.tools, tool) ? policy.tools[tool] : undefined) ?? policy.classes[actionClass];
  return alwaysAsk && decision === "allow" ? "ask" : decision;
}

/**
 * The policy for work a live turn handed off. Whatever the owner allows, every action that changes something asks
 * first: the task was written by a fast model from spoken words, which may quote other people. Denials still hold.
 */
export function handOffPolicy(policy: Policy): Policy {
  const ask = (decision: Decision): Decision => decision === "allow" ? "ask" : decision;
  const { classes } = policy;
  return {
    ...policy,
    classes: { ...classes, write: ask(classes.write), external: ask(classes.external), commitment: ask(classes.commitment) },
    // A per-tool allow would win over the class, so it is dropped; the tool then follows its class.
    tools: policy.tools && Object.fromEntries(Object.entries(policy.tools).filter(([, decision]) => decision !== "allow")),
  };
}

export type GateResult = "allowed" | "denied" | "approved" | "rejected" | "expired" | "stopped";

/** Applies the policy to one call. An ask that is not answered in time expires: a refusal, never a hang. */
export async function gate(
  policy: Policy,
  approver: Approver | undefined,
  request: Omit<ApprovalRequest, "signal">,
  signal: AbortSignal,
): Promise<{ decision: Decision; result: GateResult }> {
  const decision = decide(policy, request.tool, request.actionClass, request.alwaysAsk);
  if (decision === "allow") return { decision, result: "allowed" };
  // No approver means nobody can say yes, so an ask cannot pass.
  if (decision === "deny" || !approver) return { decision, result: "denied" };

  if (signal.aborted) return { decision, result: "stopped" };
  const both = AbortSignal.any([signal, AbortSignal.timeout(policy.approvalTimeoutMs)]);
  // An approver that throws, even synchronously, counts as a no.
  const asked = Promise.resolve().then(() => approver({ ...request, signal: both })).catch(() => false);
  const answer = await Promise.race([asked, whenAborted(both).then(() => "ended" as const)]);
  if (answer === "ended" || both.aborted) return { decision, result: signal.aborted ? "stopped" : "expired" };
  return { decision, result: answer ? "approved" : "rejected" };
}
