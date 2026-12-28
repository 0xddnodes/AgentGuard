import pc from "picocolors";
import { fmtEth } from "../core/amount.js";
import { knownSignatures } from "../core/decoder.js";
import { RULES } from "../core/engine.js";
import { fmtToken } from "../core/tokens.js";
import { loadPolicy } from "../core/policy.js";

export function policyCommand(opts: { policy: string }): number {
  const p = loadPolicy(opts.policy);
  const row = (k: string, v: string) => console.log(`  ${pc.dim(k.padEnd(28))}${v}`);
  console.log("");
  console.log(pc.green(`  ✔ ${opts.policy} is valid`));
  console.log("");
  row("network", p.network.name + (p.network.chainId ? ` (${p.network.chainId})` : ""));
  row("max per transaction", p.maxTransaction !== undefined ? fmtEth(p.maxTransaction) : pc.yellow("unlimited"));
  row("max daily spend", p.maxDailySpend !== undefined ? fmtEth(p.maxDailySpend) : pc.yellow("unlimited"));
  for (const t of p.tokenLimits)
    row(
      `${t.symbol} limit`,
      [t.maxTransaction !== undefined && `${fmtToken(t.maxTransaction, t)} per tx`, t.maxDailySpend !== undefined && `${fmtToken(t.maxDailySpend, t)} per day`]
        .filter(Boolean)
        .join(" · ") || pc.yellow("none set"),
    );
  if (p.address) row("agent wallet", p.address);
  if (p.account) row("smart account", p.account);
  row("allowed contracts", String(p.allowedContracts.length));
  for (const c of p.allowedContracts) console.log(`  ${" ".repeat(28)}${pc.dim("•")} ${c.address}${c.label ? pc.dim(` ${c.label}`) : ""}`);
  row("blocked contracts", String(p.blockedContracts.length));
  row("unlimited approvals", p.allowUnlimitedApprovals ? pc.yellow("allowed") : pc.green("blocked"));
  row("unknown contracts", p.requireHumanForUnknownContracts ? pc.yellow("human review") : pc.red("reject"));
  row("unknown recipients", p.requireHumanForUnknownRecipients ? pc.yellow("human review") : pc.red("allowed"));
  row("opaque calldata", p.allowOpaqueCalldata ? pc.yellow("allowed") : pc.green("review"));
  row("AI analysis", p.ai.enabled ? `${p.ai.provider}${process.env.OPENAI_API_KEY ? "" : pc.dim(" (no OPENAI_API_KEY → offline engine)")}` : "off");
  console.log("");
  console.log(pc.dim(`  ${Object.keys(RULES).length} rules active · ${knownSignatures().length} function signatures decoded natively`));
  console.log("");
  return 0;
}
