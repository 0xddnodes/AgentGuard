import type { Address, Hex } from "viem";

/**
 * A transaction an autonomous agent *wants* to send.
 * AgentGuard never signs or broadcasts — it only decides whether this is allowed.
 */
export interface ProposedTransaction {
  /** Wallet / smart account the agent is acting for. */
  from?: Address;
  /** Target address (contract or EOA). */
  to: Address;
  /** Native value. Wei as a decimal/hex string, or a human amount like "0.15 ETH". */
  value?: string;
  /** Calldata. Omit for a plain native transfer. */
  data?: Hex;
  chainId?: number;
  /** Optional context supplied by the agent itself. */
  agent?: {
    id?: string;
    /** What the agent *says* it is trying to do, in natural language. */
    intent?: string;
  };
  /** Free-form label used in reports, e.g. "Swap 0.02 ETH for USDC". */
  label?: string;
}

export type TxCategory =
  | "native-transfer"
  | "token-transfer"
  | "approval"
  | "swap"
  | "wrap"
  | "nft"
  | "multicall"
  | "account-execute"
  | "contract-deployment"
  | "unknown";

export interface DecodedApproval {
  token: Address;
  spender: Address;
  amount: bigint;
  unlimited: boolean;
  /** setApprovalForAll-style approvals cover every asset in a collection. */
  allAssets: boolean;
}

export interface DecodedTransaction {
  to: Address;
  from?: Address;
  value: bigint;
  chainId?: number;
  category: TxCategory;
  selector?: Hex;
  functionName?: string;
  signature?: string;
  args: Record<string, unknown>;
  approval?: DecodedApproval;
  /** Where swap output / transferred tokens end up, when the calldata says so. */
  recipient?: Address;
  decoded: boolean;
  /** Nesting level: 0 for the transaction itself, 1+ for calls inside a batch. */
  depth?: number;
  /** Inner calls of a multicall batch, decoded recursively. */
  calls?: DecodedTransaction[];
  /** Set when a batch is nested deeper than AgentGuard will unpack. */
  batchTooDeep?: boolean;
  /** Inner call of a multicall: runs on the same contract, inside the outer transaction's envelope. */
  selfCall?: boolean;
  /** Native value attached to this call alone; `value` on the root is the total moved by the whole tx. */
  ownValue?: bigint;
}

export type Severity = "critical" | "high" | "medium" | "low" | "info";
export type Effect = "reject" | "review" | "none";
export type Decision = "APPROVE" | "REVIEW" | "REJECT";

export interface Finding {
  rule: string;
  severity: Severity;
  effect: Effect;
  title: string;
  detail: string;
  /** Where the finding came from. The AI can only ever escalate. */
  source: "policy" | "ai";
}

export interface AiAnalysis {
  provider: "openai" | "offline";
  model?: string;
  summary: string;
  risks: string[];
  intentMatch: "match" | "mismatch" | "unclear" | "not-provided";
  /** AI-suggested escalation. It can raise a decision to REVIEW, never lower it. */
  escalate: boolean;
  error?: string;
}

export interface EvaluationContext {
  /** Native amount (wei) already spent today by this wallet. */
  spentToday?: bigint;
  /** Token amounts already spent today, keyed by lowercase token address. */
  tokensSpentToday?: Record<string, bigint>;
}

export interface Verdict {
  decision: Decision;
  riskScore: number;
  findings: Finding[];
  tx: DecodedTransaction;
  limits: {
    maxTransaction?: bigint;
    maxDailySpend?: bigint;
    spentToday: bigint;
    spentAfter: bigint;
  };
  /** Tokens leaving the wallet, raw units, keyed by lowercase token address. */
  tokenSpend: Record<string, bigint>;
  analysis?: AiAnalysis;
  label?: string;
  intent?: string;
}
