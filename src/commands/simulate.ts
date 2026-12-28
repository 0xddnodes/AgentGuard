import pc from "picocolors";
import { createPublicClient, http, type Hex } from "viem";
import { fmtEth, parsePolicyAmount } from "../core/amount.js";
import { analyze } from "../core/analyzer.js";
import { applyAnalysis, evaluate } from "../core/engine.js";
import { loadTransactions } from "../core/io.js";
import { loadPolicy } from "../core/policy.js";
import type { Decision, Verdict } from "../core/types.js";
import { EXIT_CODES, clean, decisionColor, renderVerdict, toJson } from "../ui/render.js";

export interface SimulateOptions {
  policy: string;
  json?: boolean;
  offline?: boolean;
  spent?: string;
  rpc?: string;
  verbose?: boolean;
}

interface DryRun {
  ok: boolean;
  gas?: bigint;
  error?: string;
}

async function dryRun(rpc: string, v: Verdict, data?: Hex): Promise<DryRun> {
  const client = createPublicClient({ transport: http(rpc) });
  const req = { account: v.tx.from, to: v.tx.to, data, value: v.tx.ownValue ?? v.tx.value };
  try {
    await client.call(req);
    const gas = v.tx.from ? await client.estimateGas({ ...req, account: v.tx.from }) : undefined;
    return { ok: true, gas };
  } catch (e) {
    const err = e as { shortMessage?: string; message: string };
    return { ok: false, error: (err.shortMessage ?? err.message).split("\n")[0] };
  }
}

/**
 * Replays a sequence of agent transactions against the policy, carrying the
 * daily spend forward — exactly what would happen if the agent ran them in order.
 */
export async function simulateCommand(files: string[], opts: SimulateOptions): Promise<number> {
  const policy = loadPolicy(opts.policy);
  const txs = loadTransactions(files);
  const rpc = opts.rpc ?? process.env.AGENTGUARD_RPC_URL;
  let spent = opts.spent ? parsePolicyAmount(opts.spent) : 0n;
  const tokens: Record<string, bigint> = {};
  const rows: { source: string; v: Verdict; dry?: DryRun }[] = [];

  for (const { source, tx } of txs) {
    let v = evaluate(tx, policy, { spentToday: spent, tokensSpentToday: tokens });
    v = applyAnalysis(v, await analyze(v, policy, { offline: opts.offline }), policy);
    const dry = rpc ? await dryRun(rpc, v, tx.data) : undefined;
    if (dry && !dry.ok && v.decision === "APPROVE") {
      v = {
        ...v,
        decision: "REVIEW",
        findings: [
          ...v.findings,
          {
            rule: "simulation-revert",
            severity: "medium",
            effect: "review",
            title: "Transaction would revert onchain",
            detail: dry.error ?? "eth_call failed",
            source: "policy",
          },
        ],
      };
    }
    if (v.decision === "APPROVE") {
      spent += v.tx.value;
      for (const [t, n] of Object.entries(v.tokenSpend)) tokens[t] = (tokens[t] ?? 0n) + n;
    }
    rows.push({ source, v, dry });
  }

  if (opts.json) {
    console.log(`[${rows.map((r) => toJson(r.v)).join(",\n")}]`);
  } else {
    if (opts.verbose) for (const r of rows) console.log("\n" + renderVerdict(r.v, policy, { title: `STEP · ${r.source}` }));
    console.log("");
    console.log(pc.bold("  SIMULATION TIMELINE") + pc.dim(`  · ${policy.network.name}${rpc ? " · onchain dry-run" : " · policy-only"}`));
    console.log(pc.dim("  " + "─".repeat(78)));
    console.log(
      pc.dim(`  ${"#".padEnd(3)}${"transaction".padEnd(34)}${"value".padEnd(13)}${"spent today".padEnd(15)}decision`),
    );
    let running = opts.spent ? parsePolicyAmount(opts.spent) : 0n;
    rows.forEach(({ source, v, dry }, i) => {
      if (v.decision === "APPROVE") running += v.tx.value;
      const label = clean(v.label ?? source).slice(0, 32).padEnd(34);
      const c = decisionColor(v.decision);
      const why = v.findings.find((f) => f.effect !== "none")?.title;
      console.log(
        `  ${String(i + 1).padEnd(3)}${label}${fmtEth(v.tx.value).padEnd(13)}${fmtEth(running).padEnd(15)}${c(pc.bold(v.decision.padEnd(8)))}` +
          (why ? pc.dim(` ${why}`) : "") +
          (dry ? (dry.ok ? pc.green(` ⛽ ${dry.gas ?? "ok"}`) : pc.red(" ⨯ reverts")) : ""),
      );
    });
    console.log(pc.dim("  " + "─".repeat(78)));
    const count = (d: Decision) => rows.filter((r) => r.v.decision === d).length;
    console.log(
      `  ${pc.green(`${count("APPROVE")} approved`)}  ${pc.yellow(`${count("REVIEW")} need review`)}  ${pc.red(
        `${count("REJECT")} rejected`,
      )}   ${pc.dim("agent spend: ")}${fmtEth(running)}${
        policy.maxDailySpend !== undefined ? pc.dim(` / ${fmtEth(policy.maxDailySpend)}`) : ""
      }`,
    );
    if (!opts.verbose) console.log(pc.dim("  run with --verbose for the full report on every step"));
    console.log("");
  }

  const worst = rows.reduce<Decision>((w, r) => (EXIT_CODES[r.v.decision] > EXIT_CODES[w] ? r.v.decision : w), "APPROVE");
  return EXIT_CODES[worst];
}
