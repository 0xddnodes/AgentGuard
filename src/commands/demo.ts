import * as p from "@clack/prompts";
import pc from "picocolors";
import { analyze } from "../core/analyzer.js";
import { applyAnalysis, evaluate } from "../core/engine.js";
import { parsePolicyYaml } from "../core/policy.js";
import { fmtEth } from "../core/amount.js";
import { DEMO_POLICY_YAML, SCENARIOS } from "../demo/scenarios.js";
import { banner, decisionColor, renderVerdict } from "../ui/render.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function demoCommand(opts: { fast?: boolean; offline?: boolean }): Promise<number> {
  const pause = opts.fast ? 0 : 900;
  const policy = parsePolicyYaml(DEMO_POLICY_YAML);

  console.log(banner());
  p.intro(pc.bgCyan(pc.black(" AgentGuard demo ")));
  p.note(
    [
      `${pc.dim("network")}           ${policy.network.name}`,
      `${pc.dim("max per tx")}        ${fmtEth(policy.maxTransaction!)}`,
      `${pc.dim("max per day")}       ${fmtEth(policy.maxDailySpend!)}`,
      `${pc.dim("allowlist")}         ${policy.allowedContracts.map((c) => c.label).join(", ")}`,
      `${pc.dim("unlimited approve")} ${policy.allowUnlimitedApprovals ? "allowed" : pc.red("blocked")}`,
      `${pc.dim("unknown contracts")} ${policy.requireHumanForUnknownContracts ? pc.yellow("human review") : pc.red("blocked")}`,
    ].join("\n"),
    "Wallet policy",
  );
  p.log.message(pc.dim("An autonomous portfolio agent is about to propose 5 transactions.\nAgentGuard sits between the agent and the chain."));
  await sleep(pause);

  const results: { title: string; decision: string }[] = [];
  let spent = 0n;
  for (const [i, s] of SCENARIOS.entries()) {
    const spin = p.spinner();
    spin.start(`${pc.dim(`[${i + 1}/${SCENARIOS.length}]`)} Agent proposes: ${pc.bold(s.title)}`);
    let v = evaluate(s.tx, policy, { spentToday: spent });
    v = applyAnalysis(v, await analyze(v, policy, { offline: opts.offline }), policy);
    await sleep(pause);
    spin.stop(`${pc.dim(`[${i + 1}/${SCENARIOS.length}]`)} ${s.title} → ${decisionColor(v.decision)(pc.bold(v.decision))}`);
    if (v.decision === "APPROVE") spent += v.tx.value;
    console.log("");
    console.log(renderVerdict(v, policy));
    results.push({ title: s.title, decision: v.decision });
    await sleep(pause);
  }

  p.note(
    results.map((r) => `${decisionColor(r.decision as never)(r.decision.padEnd(8))} ${r.title}`).join("\n"),
    "Summary",
  );
  p.outro(
    `${pc.bold("The AI explains. The policy decides.")} ${pc.dim("Your agent never gets unrestricted access to your wallet.")}`,
  );
  return 0;
}
