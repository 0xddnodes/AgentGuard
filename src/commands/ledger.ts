import pc from "picocolors";
import { fmtEth } from "../core/amount.js";
import { DEFAULT_LEDGER_FILE, FileLedger } from "../core/ledger.js";
import { loadPolicy } from "../core/policy.js";
import { fmtToken, type TokenLimit } from "../core/tokens.js";
import type { Decision } from "../core/types.js";
import { clean, decisionColor } from "../ui/render.js";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function ledgerCommand(opts: { file?: string; limit: string; json?: boolean; policy: string }): number {
  const ledger = new FileLedger(opts.file ?? DEFAULT_LEDGER_FILE);
  const limit = Math.max(1, Number.parseInt(opts.limit, 10) || 20);
  const entries = ledger.list(limit);

  if (opts.json) {
    console.log(JSON.stringify(entries, null, 2));
    return 0;
  }

  console.log("");
  console.log(pc.bold("  AGENTGUARD LEDGER") + pc.dim(`  · ${ledger.path}`));
  if (ledger.size === 0) {
    console.log(pc.dim("\n  No decisions recorded yet. Use `agentguard inspect --ledger` or `agentguard serve`.\n"));
    return 0;
  }

  // Spend per wallet over the rolling window, against the policy cap if one is loadable.
  let cap: bigint | undefined;
  let limits: TokenLimit[] = [];
  try {
    const policy = loadPolicy(opts.policy);
    cap = policy.maxDailySpend;
    limits = policy.tokenLimits;
  } catch {
    cap = undefined;
  }
  const wallets = [...new Set(entries.map((e) => e.wallet))];
  console.log("");
  console.log(pc.dim("  spend · rolling 24h"));
  for (const w of wallets) {
    const spent = ledger.spentInWindow(w);
    console.log(`  ${short(w)}  ${pc.bold(fmtEth(spent))}${cap !== undefined ? pc.dim(` / ${fmtEth(cap)}`) : ""}`);
    const tokens = ledger.tokensInWindow(w);
    for (const t of limits) {
      const n = tokens[t.address.toLowerCase()];
      if (n) console.log(`  ${" ".repeat(13)}${pc.bold(fmtToken(n, t))}${t.maxDailySpend !== undefined ? pc.dim(` / ${fmtToken(t.maxDailySpend, t)}`) : ""}`);
    }
  }

  console.log("");
  console.log(pc.dim(`  ${"time".padEnd(10)}${"decision".padEnd(10)}${"value".padEnd(13)}${"wallet".padEnd(13)}transaction`));
  for (const e of entries) {
    const time = new Date(e.ts).toLocaleTimeString("en-GB", { hour12: false });
    const c = decisionColor(e.decision as Decision);
    const why = e.approvalId ? pc.cyan(` ${e.decision === "APPROVE" ? "approved" : "denied"} by human`) : e.decision === "APPROVE" ? "" : pc.dim(` ${e.rules.slice(0, 2).join(", ")}`);
    console.log(
      `  ${pc.dim(time.padEnd(10))}${c(e.decision.padEnd(10))}${fmtEth(BigInt(e.value)).padEnd(13)}${short(e.wallet).padEnd(13)}${clean(e.label ?? short(e.to)).slice(0, 34)}${why}`,
    );
  }
  const counts = (d: Decision) => ledger.list(ledger.size).filter((e) => e.decision === d).length;
  console.log("");
  console.log(
    `  ${ledger.size} decisions · ${pc.green(`${counts("APPROVE")} approved`)} · ${pc.yellow(`${counts("REVIEW")} review`)} · ${pc.red(`${counts("REJECT")} rejected`)}` +
      (ledger.skipped ? pc.yellow(` · ${ledger.skipped} unreadable lines skipped`) : ""),
  );
  console.log("");
  return 0;
}
