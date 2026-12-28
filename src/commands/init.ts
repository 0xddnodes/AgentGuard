import { existsSync, writeFileSync } from "node:fs";
import * as p from "@clack/prompts";
import pc from "picocolors";
import { isAddress } from "viem";
import { parsePolicyAmount } from "../core/amount.js";
import { parsePolicyYaml } from "../core/policy.js";
import { banner } from "../ui/render.js";

export interface InitAnswers {
  network: string;
  maxTransaction: string;
  maxDailySpend: string;
  allowedContracts: string[];
  allowUnlimitedApprovals: boolean;
  requireHumanForUnknownContracts: boolean;
  aiEnabled: boolean;
}

export const DEFAULT_ANSWERS: InitAnswers = {
  network: "robinhood-chain-testnet",
  maxTransaction: "0.05 ETH",
  maxDailySpend: "0.2 ETH",
  allowedContracts: [],
  allowUnlimitedApprovals: false,
  requireHumanForUnknownContracts: true,
  aiEnabled: true,
};

export function renderPolicy(a: InitAnswers): string {
  const contracts = a.allowedContracts.length
    ? a.allowedContracts.map((c) => `    - "${c}"`).join("\n")
    : `    # - address: "0xYourApprovedContract"\n    #   label: DEX Router`;
  return `# ─────────────────────────────────────────────────────────────
#  AgentGuard policy
#  The AI explains. The policy decides.
#  Reference: README.md -> "Policy reference"
# ─────────────────────────────────────────────────────────────
version: 1

network:
  name: ${a.network}
  # chain_id: 0   # lock the policy to one chain id

wallet:
  max_transaction: ${a.maxTransaction}     # hard cap per transaction
  max_daily_spend: ${a.maxDailySpend}      # rolling cap per day
  # account: "0xYourSmartAccount"   # ERC-4337 account: execute/executeBatch are checked call by call
  # address: "0xYourAgentWallet"    # reject transactions from any other wallet
  token_limits: []                 # limits in the token's own units, e.g.
  #  - address: "0xUSDC"
  #    symbol: USDC
  #    decimals: 6
  #    max_transaction: 500 USDC
  #    max_daily_spend: 1000 USDC

permissions:
  allowed_contracts:
${contracts}
  blocked_contracts: []
  allowed_recipients: []           # wallets the agent may pay without asking
  require_human_for_unknown_recipients: true
  allow_unlimited_approvals: ${a.allowUnlimitedApprovals}
  require_human_for_unknown_contracts: ${a.requireHumanForUnknownContracts}
  blocked_functions: []            # e.g. [setApprovalForAll]
  allow_opaque_calldata: false     # undecodable calls -> REVIEW
  enforce_self_recipient: true     # swaps must pay out to the agent's wallet

ai:
  enabled: ${a.aiEnabled}                    # uses OPENAI_API_KEY if set, offline engine otherwise
  provider: openai
  model: gpt-4o-mini
  can_escalate: true               # AI may raise APPROVE -> REVIEW. It can never approve.
`;
}

const cancelled = (v: unknown): v is symbol => p.isCancel(v);

export async function initCommand(opts: { yes?: boolean; force?: boolean; output: string }): Promise<number> {
  const out = opts.output;
  if (existsSync(out) && !opts.force) {
    if (opts.yes) {
      console.error(pc.red(`${out} already exists. Use --force to overwrite.`));
      return 1;
    }
  }

  if (opts.yes) {
    writeFileSync(out, renderPolicy(DEFAULT_ANSWERS));
    console.log(pc.green(`✔ Wrote ${out}`) + pc.dim(" with safe defaults"));
    return 0;
  }

  console.log(banner());
  p.intro(pc.bgCyan(pc.black(" agentguard init ")));

  if (existsSync(out) && !opts.force) {
    const overwrite = await p.confirm({ message: `${out} already exists. Overwrite it?`, initialValue: false });
    if (cancelled(overwrite) || !overwrite) {
      p.cancel("Kept your existing policy.");
      return 0;
    }
  }

  const validAmount = (v: string | undefined) => {
    try {
      parsePolicyAmount(v ?? "");
      return undefined;
    } catch {
      return 'Enter an amount like "0.05 ETH"';
    }
  };

  const answers = await p.group(
    {
      network: () =>
        p.select({
          message: "Which network will your agent operate on?",
          options: [
            { value: "robinhood-chain-testnet", label: "Robinhood Chain Testnet", hint: "recommended" },
            { value: "robinhood-chain", label: "Robinhood Chain" },
            { value: "ethereum", label: "Ethereum" },
            { value: "base", label: "Base" },
            { value: "arbitrum", label: "Arbitrum One" },
          ],
        }),
      maxTransaction: () =>
        p.text({ message: "Max value per transaction?", placeholder: "0.05 ETH", defaultValue: "0.05 ETH", validate: (v) => (v ? validAmount(v) : undefined) }),
      maxDailySpend: () =>
        p.text({ message: "Max spend per day?", placeholder: "0.2 ETH", defaultValue: "0.2 ETH", validate: (v) => (v ? validAmount(v) : undefined) }),
      contracts: () =>
        p.text({
          message: "Allowlisted contract addresses (comma separated, optional)",
          placeholder: "0xRouter..., 0xToken...",
          defaultValue: "",
          validate: (v) => {
            const bad = (v ?? "").split(",").map((s) => s.trim()).filter(Boolean).find((a) => !isAddress(a, { strict: false }));
            return bad ? `Not a valid address: ${bad}` : undefined;
          },
        }),
      allowUnlimitedApprovals: () =>
        p.confirm({ message: "Allow the agent to grant UNLIMITED token approvals?", initialValue: false }),
      requireHumanForUnknownContracts: () =>
        p.confirm({ message: "Unknown contracts: ask a human instead of hard-rejecting?", initialValue: true }),
      aiEnabled: () => p.confirm({ message: "Enable AI intent analysis? (uses OPENAI_API_KEY if present)", initialValue: true }),
    },
    {
      onCancel: () => {
        p.cancel("Setup cancelled.");
        process.exit(0);
      },
    },
  );

  const a: InitAnswers = {
    network: answers.network as string,
    maxTransaction: (answers.maxTransaction as string) || DEFAULT_ANSWERS.maxTransaction,
    maxDailySpend: (answers.maxDailySpend as string) || DEFAULT_ANSWERS.maxDailySpend,
    allowedContracts: String(answers.contracts ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    allowUnlimitedApprovals: answers.allowUnlimitedApprovals as boolean,
    requireHumanForUnknownContracts: answers.requireHumanForUnknownContracts as boolean,
    aiEnabled: answers.aiEnabled as boolean,
  };

  const yaml = renderPolicy(a);
  parsePolicyYaml(yaml); // never write a policy we can't load
  writeFileSync(out, yaml);

  p.note(
    [
      `${pc.cyan("agentguard inspect")} tx.json       ${pc.dim("analyze one transaction")}`,
      `${pc.cyan("agentguard simulate")} ./txs/       ${pc.dim("replay an agent session")}`,
      `${pc.cyan("agentguard demo")}                  ${pc.dim("see it in action")}`,
    ].join("\n"),
    "Next steps",
  );
  p.outro(pc.green(`✔ Policy written to ${out}`));
  return 0;
}
