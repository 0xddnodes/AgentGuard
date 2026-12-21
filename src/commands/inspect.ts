import pc from "picocolors";
import { parsePolicyAmount } from "../core/amount.js";
import { analyze } from "../core/analyzer.js";
import { applyAnalysis, evaluate } from "../core/engine.js";
import { loadTransactions, readStdin } from "../core/io.js";
import { DEFAULT_LEDGER_FILE, FileLedger, authorize, spendingWallet } from "../core/ledger.js";
import { fmtEth } from "../core/amount.js";
import { loadPolicy } from "../core/policy.js";
import type { Decision } from "../core/types.js";
import { EXIT_CODES, renderVerdict, toJson } from "../ui/render.js";

export interface InspectOptions {
  policy: string;
  json?: boolean;
  offline?: boolean;
  spent?: string;
  /** true = default ledger file, string = custom path. */
  ledger?: boolean | string;
}

export async function inspectCommand(files: string[], opts: InspectOptions): Promise<number> {
  const policy = loadPolicy(opts.policy);
  const txs = files.length === 0 || files[0] === "-" ? await readStdin() : loadTransactions(files);
  const spentToday = opts.spent ? parsePolicyAmount(opts.spent) : 0n;
  if (opts.ledger && opts.spent) throw new Error("Use either --ledger or --spent, not both: the ledger already tracks spend.");
  const ledger = opts.ledger ? new FileLedger(typeof opts.ledger === "string" ? opts.ledger : DEFAULT_LEDGER_FILE) : undefined;

  let worst: Decision = "APPROVE";
  const results: string[] = [];
  for (const { source, tx } of txs) {
    let v;
    if (ledger) {
      v = (await authorize(tx, policy, ledger, { offline: opts.offline, source: "cli" })).verdict;
    } else {
      v = evaluate(tx, policy, { spentToday });
      v = applyAnalysis(v, await analyze(v, policy, { offline: opts.offline }), policy);
    }
    if (EXIT_CODES[v.decision] > EXIT_CODES[worst]) worst = v.decision;
    if (opts.json) results.push(toJson(v));
    else {
      console.log("");
      console.log(renderVerdict(v, policy, { title: `TRANSACTION ANALYSIS · ${source}` }));
      if (ledger) {
        const w = spendingWallet(v.tx);
        console.log(
          pc.dim(`  ledger · recorded ${v.decision} · ${w.slice(0, 6)}…${w.slice(-4)} spent ${fmtEth(ledger.spentInWindow(w))} in the last 24h`),
        );
      }
    }
  }
  if (opts.json) console.log(results.length === 1 ? results[0] : `[${results.join(",\n")}]`);
  else if (txs.length > 1) console.log(pc.dim(`\n  ${txs.length} transactions inspected · worst decision: `) + pc.bold(worst));
  return EXIT_CODES[worst];
}
