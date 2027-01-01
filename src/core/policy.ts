import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import type { Address } from "viem";
import { parsePolicyAmount } from "./amount.js";
import { normalizeAddress } from "./decoder.js";
import { parseTokenAmount, type TokenLimit } from "./tokens.js";

export const DEFAULT_POLICY_FILE = "agentguard.yaml";

const amount = z.union([z.string(), z.number()]);
/** YAML turns an empty list with only comments into null — treat that as []. */
const list = <T extends z.ZodTypeAny>(t: T) => z.preprocess((v) => (v === null ? undefined : v), z.array(t).default([]));
const contractEntry = z.union([
  z.string(),
  z.strictObject({ address: z.string(), label: z.string().optional() }),
]);

/** Strict on purpose: a misspelled key must be an error, or the limit it was meant to set silently disappears. */
export const PolicySchema = z.strictObject({
  version: z.literal(1).default(1),
  network: z
    .strictObject({
      name: z.string().default("robinhood-chain-testnet"),
      chain_id: z.number().int().positive().optional(),
    })
    .default({ name: "robinhood-chain-testnet" }),
  wallet: z
    .strictObject({
      max_transaction: amount.optional(),
      max_daily_spend: amount.optional(),
      /** The agent's ERC-4337 smart account. execute()/executeBatch() on it are unpacked and checked call by call. */
      account: z.string().optional(),
      /** The only wallet this agent may send from. Anything else is rejected. */
      address: z.string().optional(),
      /** Limits in a token's own units. Amounts look like "500 USDC". */
      token_limits: list(
        z.strictObject({
          address: z.string(),
          symbol: z.string().min(1),
          decimals: z.number().int().min(0).max(36),
          max_transaction: amount.optional(),
          max_daily_spend: amount.optional(),
        }),
      ),
    })
    .default({ token_limits: [] }),
  permissions: z
    .strictObject({
      allowed_contracts: list(contractEntry),
      blocked_contracts: list(contractEntry),
      /** People and wallets the agent may pay. Contracts on the allowlist count too. */
      allowed_recipients: list(contractEntry),
      require_human_for_unknown_recipients: z.boolean().default(true),
      allow_unlimited_approvals: z.boolean().default(false),
      require_human_for_unknown_contracts: z.boolean().default(true),
      blocked_functions: list(z.string()),
      allow_opaque_calldata: z.boolean().default(false),
      enforce_self_recipient: z.boolean().default(true),
    })
    .default({
      allowed_contracts: [],
      blocked_contracts: [],
      allowed_recipients: [],
      require_human_for_unknown_recipients: true,
      allow_unlimited_approvals: false,
      require_human_for_unknown_contracts: true,
      blocked_functions: [],
      allow_opaque_calldata: false,
      enforce_self_recipient: true,
    }),
  ai: z
    .strictObject({
      enabled: z.boolean().default(true),
      provider: z.enum(["openai", "offline"]).default("openai"),
      model: z.string().optional(),
      can_escalate: z.boolean().default(true),
    })
    .default({ enabled: true, provider: "openai", can_escalate: true }),
});

export type PolicyFile = z.infer<typeof PolicySchema>;

export interface ContractRef {
  address: Address;
  label?: string;
}

/** Policy with every amount and address normalised — what the engine consumes. */
export interface Policy {
  raw: PolicyFile;
  network: { name: string; chainId?: number };
  maxTransaction?: bigint;
  maxDailySpend?: bigint;
  account?: Address;
  /** The only wallet the agent may send from, when set. */
  address?: Address;
  tokenLimits: TokenLimit[];
  allowedRecipients: ContractRef[];
  requireHumanForUnknownRecipients: boolean;
  allowedContracts: ContractRef[];
  blockedContracts: ContractRef[];
  allowUnlimitedApprovals: boolean;
  requireHumanForUnknownContracts: boolean;
  blockedFunctions: string[];
  allowOpaqueCalldata: boolean;
  enforceSelfRecipient: boolean;
  ai: { enabled: boolean; provider: "openai" | "offline"; model?: string; canEscalate: boolean };
}

function refs(list: z.infer<typeof contractEntry>[], field: string): ContractRef[] {
  return list.map((e) =>
    typeof e === "string"
      ? { address: normalizeAddress(e, field) }
      : { address: normalizeAddress(e.address, field), label: e.label },
  );
}

export function compilePolicy(input: unknown): Policy {
  const parsed = PolicySchema.safeParse(input ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  • ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new Error(`Invalid policy:\n${issues}`);
  }
  const p = parsed.data;
  return {
    raw: p,
    network: { name: p.network.name, chainId: p.network.chain_id },
    maxTransaction: p.wallet.max_transaction !== undefined ? parsePolicyAmount(p.wallet.max_transaction) : undefined,
    maxDailySpend: p.wallet.max_daily_spend !== undefined ? parsePolicyAmount(p.wallet.max_daily_spend) : undefined,
    account: p.wallet.account ? normalizeAddress(p.wallet.account, "wallet.account") : undefined,
    address: p.wallet.address ? normalizeAddress(p.wallet.address, "wallet.address") : undefined,
    tokenLimits: p.wallet.token_limits.map((t) => ({
      address: normalizeAddress(t.address, "token_limits"),
      symbol: t.symbol,
      decimals: t.decimals,
      maxTransaction: t.max_transaction !== undefined ? parseTokenAmount(t.max_transaction, t.symbol, t.decimals) : undefined,
      maxDailySpend: t.max_daily_spend !== undefined ? parseTokenAmount(t.max_daily_spend, t.symbol, t.decimals) : undefined,
    })),
    allowedRecipients: refs(p.permissions.allowed_recipients, "allowed_recipients"),
    requireHumanForUnknownRecipients: p.permissions.require_human_for_unknown_recipients,
    allowedContracts: refs(p.permissions.allowed_contracts, "allowed_contracts"),
    blockedContracts: refs(p.permissions.blocked_contracts, "blocked_contracts"),
    allowUnlimitedApprovals: p.permissions.allow_unlimited_approvals,
    requireHumanForUnknownContracts: p.permissions.require_human_for_unknown_contracts,
    blockedFunctions: p.permissions.blocked_functions,
    allowOpaqueCalldata: p.permissions.allow_opaque_calldata,
    enforceSelfRecipient: p.permissions.enforce_self_recipient,
    ai: {
      enabled: p.ai.enabled,
      provider: p.ai.provider,
      model: p.ai.model,
      canEscalate: p.ai.can_escalate,
    },
  };
}

export function parsePolicyYaml(text: string): Policy {
  return compilePolicy(YAML.parse(text));
}

export function loadPolicy(path = DEFAULT_POLICY_FILE): Policy {
  const full = resolve(path);
  if (!existsSync(full)) {
    throw new Error(`No policy found at ${path}. Run \`agentguard init\` to create one.`);
  }
  return parsePolicyYaml(readFileSync(full, "utf8"));
}

export function labelFor(policy: Policy, address?: Address): string | undefined {
  if (!address) return undefined;
  const a = address.toLowerCase();
  if (policy.account?.toLowerCase() === a) return "Agent account";
  if (policy.address?.toLowerCase() === a) return "Agent wallet";
  return (
    [...policy.allowedContracts, ...policy.blockedContracts, ...policy.allowedRecipients].find((c) => c.address.toLowerCase() === a)?.label ??
    policy.tokenLimits.find((t) => t.address.toLowerCase() === a)?.symbol
  );
}
