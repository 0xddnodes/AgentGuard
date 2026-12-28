/**
 * AgentGuard programmatic API (SDK preview).
 *
 *   import { guard, parsePolicyYaml } from "agentguard";
 *   const verdict = await guard(tx, policy);
 *   if (verdict.decision !== "APPROVE") throw new Error("blocked by AgentGuard");
 */
import { analyze } from "./core/analyzer.js";
import { applyAnalysis, evaluate } from "./core/engine.js";
import type { Policy } from "./core/policy.js";
import type { EvaluationContext, ProposedTransaction, Verdict } from "./core/types.js";

export * from "./core/types.js";
export { evaluate, applyAnalysis, RULES, decide, riskScore } from "./core/engine.js";
export { decodeTransaction, knownSignatures } from "./core/decoder.js";
export { analyze, offlineAnalysis, describe } from "./core/analyzer.js";
export { compilePolicy, loadPolicy, parsePolicyYaml, PolicySchema, type Policy } from "./core/policy.js";
export { parsePolicyAmount, parseTxValue, fmtEth } from "./core/amount.js";
export {
  authorize,
  FileLedger,
  MemoryLedger,
  spendContext,
  spendingWallet,
  DEFAULT_LEDGER_FILE,
  SPEND_WINDOW_MS,
  type LedgerEntry,
  type AuthorizeOptions,
} from "./core/ledger.js";
export {
  ApprovalQueue,
  ApprovalError,
  txDigest,
  DEFAULT_APPROVAL_TTL_MS,
  type Approval,
  type ApprovalStatus,
  type ApprovalQueueOptions,
} from "./core/approvals.js";
export { fmtToken, parseTokenAmount, tokenOutflows, type TokenLimit } from "./core/tokens.js";
export { createAgentGuardServer, policySummary, type ServerOptions } from "./server.js";
export { VERSION } from "./version.js";

/** Evaluate a proposed transaction: deterministic policy first, then AI analysis (which can only escalate). */
export async function guard(
  tx: ProposedTransaction,
  policy: Policy,
  opts: EvaluationContext & { offline?: boolean } = {},
): Promise<Verdict> {
  const v = evaluate(tx, policy, opts);
  return applyAnalysis(v, await analyze(v, policy, { offline: opts.offline }), policy);
}
