import pc from "picocolors";
import { fmtEth } from "../core/amount.js";
import { clean } from "../ui/render.js";

export interface OperatorOptions {
  url: string;
  token?: string;
  json?: boolean;
  note?: string;
}

interface ApprovalView {
  id: string;
  status: string;
  digest: string;
  expiresAt: string;
  verdict: {
    label?: string;
    intent?: string;
    riskScore: number;
    tx: { to: string; from?: string; value: string; category: string; functionName?: string; recipient?: string };
    findings: { title: string; detail: string; effect: string }[];
    analysis?: { summary: string };
  };
}

async function call(opts: OperatorOptions, method: string, path: string, body?: unknown) {
  const token = opts.token ?? process.env.AGENTGUARD_OPERATOR_TOKEN;
  if (!token) throw new Error("Set AGENTGUARD_OPERATOR_TOKEN (printed when `agentguard serve` starts), or pass --token.");
  let res: Response;
  try {
    res = await fetch(new URL(path, opts.url), {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(`Could not reach AgentGuard at ${opts.url}. Is \`agentguard serve\` running?`);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Server answered ${res.status}`);
  return data as unknown;
}

function print(a: ApprovalView): void {
  const { tx } = a.verdict;
  const row = (k: string, v: string) => console.log(`    ${pc.dim(k.padEnd(11))}${v}`);
  const left = Math.max(0, Math.ceil((Date.parse(a.expiresAt) - Date.now()) / 60_000));
  console.log(`  ${pc.yellow("◆")} ${pc.bold(a.id)}  ${clean(a.verdict.analysis?.summary ?? tx.category)}`);
  row("to", tx.to + (tx.functionName ? pc.dim(` ${tx.functionName}(…)`) : ""));
  if (tx.recipient && tx.recipient !== tx.to) row("recipient", tx.recipient);
  row("value", fmtEth(BigInt(tx.value)));
  if (a.verdict.intent) row("agent says", pc.italic(`"${clean(a.verdict.intent)}"`));
  for (const f of a.verdict.findings) row("why", `${f.title}. ${pc.dim(clean(f.detail))}`);
  row("risk", `${a.verdict.riskScore}/100${pc.dim(`  · expires in ${left} min`)}`);
  console.log("");
}

export async function approvalsCommand(opts: OperatorOptions): Promise<number> {
  const { approvals } = (await call(opts, "GET", "/v1/approvals?status=pending")) as { approvals: ApprovalView[] };
  if (opts.json) {
    console.log(JSON.stringify(approvals, null, 2));
    return 0;
  }
  console.log("");
  if (!approvals.length) console.log(pc.green("  ✔ Nothing is waiting for you.\n"));
  else {
    console.log(pc.bold(`  ${approvals.length} WAITING FOR A HUMAN\n`));
    approvals.forEach(print);
    console.log(pc.dim("  agentguard approve <id>   ·   agentguard deny <id> --note \"why\"\n"));
  }
  return 0;
}

export async function resolveCommand(action: "approve" | "deny", id: string, opts: OperatorOptions): Promise<number> {
  const a = (await call(opts, "POST", `/v1/approvals/${encodeURIComponent(id)}/${action}`, { note: opts.note })) as ApprovalView;
  if (opts.json) console.log(JSON.stringify(a, null, 2));
  else if (action === "approve") console.log(pc.green(`\n  ✔ Approved ${a.id}.`) + pc.dim(` Covers this exact transaction, once: ${a.digest.slice(0, 18)}…\n`));
  else console.log(pc.red(`\n  ✖ Denied ${a.id}.\n`));
  return 0;
}
