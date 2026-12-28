import type { Address } from "viem";
import { fmtEth } from "./amount.js";
import { decodeTransaction } from "./decoder.js";

/** The transaction plus every call nested inside it. */
export function flattenCalls(tx: DecodedTransaction): DecodedTransaction[] {
  return [tx, ...(tx.calls ?? []).flatMap(flattenCalls)];
}
import { labelFor, type Policy } from "./policy.js";
import { fmtToken, tokenOutflows } from "./tokens.js";
import type {
  AiAnalysis,
  Decision,
  DecodedTransaction,
  EvaluationContext,
  Finding,
  ProposedTransaction,
  Severity,
  Verdict,
} from "./types.js";

/**
 * The policy engine is deterministic and has the final say.
 * AI analysis is advisory: it can escalate APPROVE -> REVIEW, never the other way.
 */

type Rule = (tx: DecodedTransaction, policy: Policy, ctx: Required<EvaluationContext>) => Finding[];

const eq = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const inList = (addr: Address | undefined, list: { address: Address }[]) => list.some((c) => eq(c.address, addr));
const name = (policy: Policy, a?: Address) => {
  const l = labelFor(policy, a);
  return l ? `${l} (${short(a!)})` : short(a ?? "unknown");
};
export const short = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

const finding = (
  rule: string,
  severity: Severity,
  effect: Finding["effect"],
  title: string,
  detail: string,
): Finding => ({ rule, severity, effect, title, detail, source: "policy" });

export const RULES: Record<string, Rule> = {
  "chain-mismatch": (tx, p) =>
    p.network.chainId && tx.chainId && tx.chainId !== p.network.chainId
      ? [
          finding(
            "chain-mismatch",
            "critical",
            "reject",
            "Wrong network",
            `Transaction targets chain ${tx.chainId}, policy is locked to ${p.network.name} (${p.network.chainId}).`,
          ),
        ]
      : [],

  "blocked-contract": (tx, p) =>
    inList(tx.to, p.blockedContracts)
      ? [finding("blocked-contract", "critical", "reject", "Blocked contract", `${name(p, tx.to)} is on the blocklist.`)]
      : [],

  "blocked-recipient": (tx, p) =>
    tx.recipient && !eq(tx.recipient, tx.to) && inList(tx.recipient, p.blockedContracts)
      ? [
          finding(
            "blocked-recipient",
            "critical",
            "reject",
            "Funds routed to blocked address",
            `Assets from this call end up at ${name(p, tx.recipient)}, which is on the blocklist.`,
          ),
        ]
      : [],

  "max-transaction": (tx, p) =>
    p.maxTransaction !== undefined && tx.value > p.maxTransaction
      ? [
          finding(
            "max-transaction",
            "high",
            "reject",
            "Transaction exceeds spending limit",
            `${fmtEth(tx.value)} is above the per-transaction limit of ${fmtEth(p.maxTransaction)}.`,
          ),
        ]
      : [],

  "max-daily-spend": (tx, p, ctx) =>
    p.maxDailySpend !== undefined && tx.value > 0n && ctx.spentToday + tx.value > p.maxDailySpend
      ? [
          finding(
            "max-daily-spend",
            "high",
            "reject",
            "Daily spending limit exceeded",
            `${fmtEth(ctx.spentToday)} already spent today + ${fmtEth(tx.value)} would exceed the daily cap of ${fmtEth(p.maxDailySpend)}.`,
          ),
        ]
      : [],

  "unknown-contract": (tx, p) => {
    if (tx.category === "native-transfer") return [];
    // Calls into the agent's own smart account are fine; what it executes is checked call by call.
    if (tx.category === "account-execute" && eq(tx.to, p.account)) return [];
    if (inList(tx.to, p.allowedContracts) || inList(tx.to, p.blockedContracts)) return [];
    // An approval's target is the token itself; what matters is the spender (see approval-spender).
    if (tx.approval) return [];
    return [
      p.requireHumanForUnknownContracts
        ? finding(
            "unknown-contract",
            "medium",
            "review",
            "Unknown contract — human approval required",
            `${short(tx.to)} is not on the allowlist. A human must sign off before the agent can interact with it.`,
          )
        : finding(
            "unknown-contract",
            "high",
            "reject",
            "Unauthorized contract interaction",
            `${short(tx.to)} is not on the allowlist.`,
          ),
    ];
  },

  "unlimited-approval": (tx, p) => {
    const a = tx.approval;
    if (!a || !a.unlimited || p.allowUnlimitedApprovals) return [];
    return [
      finding(
        "unlimited-approval",
        "critical",
        "reject",
        a.allAssets ? "Approval for ALL assets in collection" : "Unlimited token approval",
        a.allAssets
          ? `setApprovalForAll would let ${name(p, a.spender)} move every asset in ${short(a.token)}.`
          : `The agent is granting ${name(p, a.spender)} unlimited spending of token ${name(p, a.token)}. A compromised spender could drain the wallet.`,
      ),
    ];
  },

  "approval-spender": (tx, p) => {
    const a = tx.approval;
    if (!a || inList(a.spender, p.allowedContracts)) return [];
    if (inList(a.spender, p.blockedContracts))
      return [finding("approval-spender", "critical", "reject", "Approval to blocked spender", `${name(p, a.spender)} is on the blocklist.`)];
    return [
      finding(
        "approval-spender",
        "high",
        p.requireHumanForUnknownContracts ? "review" : "reject",
        "Approval to unknown spender",
        `${short(a.spender)} is not an allowlisted contract.`,
      ),
    ];
  },

  "blocked-function": (tx, p) =>
    tx.functionName && p.blockedFunctions.includes(tx.functionName)
      ? [finding("blocked-function", "high", "reject", "Blocked function", `\`${tx.functionName}\` is disabled by policy.`)]
      : [],

  "opaque-calldata": (tx, p) =>
    !tx.decoded && !p.allowOpaqueCalldata
      ? [
          finding(
            "opaque-calldata",
            "medium",
            "review",
            "Opaque calldata",
            `Selector ${tx.selector ?? "?"} could not be decoded. AgentGuard can't verify what this call does.`,
          ),
        ]
      : [],

  "batch-too-deep": (tx) =>
    tx.batchTooDeep
      ? [
          finding(
            "batch-too-deep",
            "high",
            "review",
            "Batch nested too deep",
            `This batch nests more multicalls than AgentGuard unpacks, so its inner calls can't be verified.`,
          ),
        ]
      : [],

  "recipient-redirect": (tx, p) => {
    if (!p.enforceSelfRecipient || !tx.from || !tx.recipient) return [];
    if (tx.category !== "swap") return [];
    if (eq(tx.recipient, tx.from)) return [];
    return [
      finding(
        "recipient-redirect",
        "critical",
        "reject",
        "Swap output redirected",
        `Swap proceeds go to ${name(p, tx.recipient)} instead of the agent's own wallet ${short(tx.from)}.`,
      ),
    ];
  },

  // An allowlisted token contract says nothing about who receives the tokens.
  "unknown-recipient": (tx, p) => {
    const to = paymentTo(tx);
    if (!to || !p.requireHumanForUnknownRecipients) return [];
    if (eq(to, tx.from) || eq(to, p.account) || eq(to, p.address)) return [];
    if ([p.allowedRecipients, p.allowedContracts, p.blockedContracts].some((l) => inList(to, l))) return [];
    return [
      finding(
        "unknown-recipient",
        "high",
        "review",
        "Payment to unknown recipient",
        `${short(to)} is not on the allowlist. A human must sign off before the agent can pay it.`,
      ),
    ];
  },

  // Redirect checks and daily caps are per wallet; without a sender they would silently not apply.
  "missing-sender": (tx, p) => {
    if (tx.from || (tx.category === "account-execute" && eq(tx.to, p.account))) return [];
    const spends = tx.value > 0n || Object.keys(tokenOutflows(flattenCalls(tx))).length > 0;
    if (!spends && !flattenCalls(tx).some((c) => c.category === "swap")) return [];
    return [
      finding(
        "missing-sender",
        "high",
        "review",
        "Sender not specified",
        "The transaction has no `from`, so AgentGuard can't check whose budget it spends or where swap output should go.",
      ),
    ];
  },

  "wrong-sender": (tx, p) => {
    if (!p.address || !tx.from || eq(tx.from, p.address) || eq(tx.from, p.account)) return [];
    if (tx.category === "account-execute" && eq(tx.to, p.account)) return [];
    return [
      finding(
        "wrong-sender",
        "critical",
        "reject",
        "Transaction from another wallet",
        `${short(tx.from)} is not the agent wallet this policy covers (${short(p.address)}).`,
      ),
    ];
  },

  "token-limit": (tx, p, ctx) => {
    const calls = flattenCalls(tx);
    const spend = tokenOutflows(calls);
    return p.tokenLimits.flatMap((t) => {
      const key = t.address.toLowerCase();
      const out = spend[key] ?? 0n;
      const spent = ctx.tokensSpentToday[key] ?? 0n;
      const found: Finding[] = [];
      if (t.maxTransaction !== undefined && out > t.maxTransaction)
        found.push(
          finding(
            "token-limit",
            "high",
            "reject",
            `Transaction exceeds ${t.symbol} limit`,
            `${fmtToken(out, t)} is above the per-transaction limit of ${fmtToken(t.maxTransaction, t)}.`,
          ),
        );
      if (t.maxDailySpend !== undefined && out > 0n && spent + out > t.maxDailySpend)
        found.push(
          finding(
            "token-limit",
            "high",
            "reject",
            `Daily ${t.symbol} limit exceeded`,
            `${fmtToken(spent, t)} already spent today + ${fmtToken(out, t)} would exceed the daily cap of ${fmtToken(t.maxDailySpend, t)}.`,
          ),
        );
      // An approval is a promise to let someone else spend, so it answers to the same limit.
      const cap = t.maxTransaction ?? t.maxDailySpend;
      const allowance = calls.find((c) => c.approval && !c.approval.unlimited && eq(c.approval.token, t.address) && cap !== undefined && c.approval.amount > cap);
      if (allowance)
        found.push(
          finding(
            "token-limit",
            "high",
            "reject",
            `Approval exceeds ${t.symbol} limit`,
            `Letting ${name(p, allowance.approval!.spender)} spend ${fmtToken(allowance.approval!.amount, t)} is above the limit of ${fmtToken(cap!, t)}.`,
          ),
        );
      return found;
    });
  },
};

/** Where a plain payment (ETH, ERC-20 or NFT transfer) lands. Swaps have their own rule. */
const paymentTo = (tx: DecodedTransaction): Address | undefined =>
  tx.category === "native-transfer" && tx.value === 0n
    ? undefined
    : tx.category === "native-transfer" || tx.category === "token-transfer" || tx.category === "nft"
      ? tx.recipient
      : undefined;

const SEVERITY_WEIGHT: Record<Severity, number> = { critical: 45, high: 30, medium: 15, low: 5, info: 0 };

/** Severity-weighted score, floored by the decision so a REJECT never reads as "low risk". */
export function riskScore(findings: Finding[]): number {
  const raw = Math.min(100, findings.reduce((s, f) => s + SEVERITY_WEIGHT[f.severity], 0));
  const floor = { REJECT: 70, REVIEW: 35, APPROVE: 0 }[decide(findings)];
  return Math.max(raw, floor);
}

export function decide(findings: Finding[]): Decision {
  if (findings.some((f) => f.effect === "reject")) return "REJECT";
  if (findings.some((f) => f.effect === "review")) return "REVIEW";
  return "APPROVE";
}

/**
 * Rules about the transaction envelope (target, chain, native value). Calls inside
 * a batch share the envelope, so these only run once, on the outer transaction.
 */
const ENVELOPE_RULES = new Set(["chain-mismatch", "blocked-contract", "unknown-contract", "max-transaction", "max-daily-spend"]);
/** Rules about the whole transaction: its sender, and the total it moves. Applied once. */
const VALUE_RULES = new Set(["max-transaction", "max-daily-spend", "token-limit", "missing-sender", "wrong-sender"]);

/** Run every rule against the transaction and, recursively, every call inside a batch. */
function runRules(tx: DecodedTransaction, policy: Policy, ctx: Required<EvaluationContext>, path: string): Finding[] {
  const out: Finding[] = [];
  for (const [id, rule] of Object.entries(RULES)) {
    if (path && tx.selfCall && ENVELOPE_RULES.has(id)) continue;
    if (path && VALUE_RULES.has(id)) continue;
    for (const f of rule(tx, policy, ctx)) {
      out.push(path ? { ...f, detail: `In call #${path}: ${f.detail}` } : f);
    }
  }
  tx.calls?.forEach((call, i) => {
    out.push(...runRules(call, policy, ctx, path ? `${path}.${i + 1}` : `${i + 1}`));
  });
  return out;
}

/** Run the deterministic policy engine. Synchronous, no network, no AI. */
export function evaluate(input: ProposedTransaction, policy: Policy, ctx: EvaluationContext = {}): Verdict {
  const decoded = decodeTransaction(input);
  // ETH can leave through calls a smart account makes, not just through msg.value.
  const total = flattenCalls(decoded).reduce((sum, c) => sum + c.value, 0n);
  const tx: DecodedTransaction = total === decoded.value ? decoded : { ...decoded, value: total, ownValue: decoded.value };
  const spentToday = ctx.spentToday ?? 0n;
  const findings = runRules(tx, policy, { spentToday, tokensSpentToday: ctx.tokensSpentToday ?? {} }, "");
  return {
    decision: decide(findings),
    riskScore: riskScore(findings),
    findings,
    tx,
    limits: {
      maxTransaction: policy.maxTransaction,
      maxDailySpend: policy.maxDailySpend,
      spentToday,
      spentAfter: spentToday + tx.value,
    },
    tokenSpend: tokenOutflows(flattenCalls(tx)),
    label: input.label,
    intent: input.agent?.intent,
  };
}

/** Fold AI analysis into a verdict. The AI may escalate to REVIEW but never approve. */
export function applyAnalysis(v: Verdict, analysis: AiAnalysis, policy: Policy): Verdict {
  const findings = [...v.findings];
  if (policy.ai.canEscalate && analysis.escalate && v.decision === "APPROVE") {
    findings.push({
      rule: "ai-escalation",
      severity: "medium",
      effect: "review",
      title: analysis.intentMatch === "mismatch" ? "Agent intent mismatch" : "AI flagged suspicious behaviour",
      detail: analysis.risks[0] ?? analysis.summary,
      source: "ai",
    });
  }
  return { ...v, findings, analysis, decision: decide(findings), riskScore: riskScore(findings) };
}
