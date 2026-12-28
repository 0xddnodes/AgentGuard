import { randomBytes } from "node:crypto";
import pc from "picocolors";
import { fmtEth } from "../core/amount.js";
import { ApprovalQueue, type Approval } from "../core/approvals.js";
import { DEFAULT_LEDGER_FILE, FileLedger } from "../core/ledger.js";
import { loadPolicy } from "../core/policy.js";
import { createAgentGuardServer } from "../server.js";
import { banner, clean, decisionColor } from "../ui/render.js";

export interface ServeOptions {
  policy: string;
  port: string;
  host: string;
  ledger?: string;
  token?: string;
  offline?: boolean;
  insecure?: boolean;
  operatorToken?: string;
  approvalTtl: string;
  notify?: string;
  approvals?: boolean;
}

/** What the calldata does, not what the agent called it. */
const what = (a: Approval) => clean(a.verdict.analysis?.summary ?? a.verdict.tx.to);

/** POST a plain JSON message to a webhook. Failing to notify must never affect the decision. */
async function notify(url: string, a: Approval): Promise<void> {
  const why = a.verdict.findings.find((f) => f.effect === "review");
  const text = `AgentGuard needs a human: ${what(a)} ${why ? `${why.title}. ` : ""}Approve with: agentguard approve ${a.id}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, id: a.id, expiresAt: a.expiresAt }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`webhook answered ${res.status}`);
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);

export async function serveCommand(opts: ServeOptions): Promise<number> {
  const policy = loadPolicy(opts.policy);
  const ledger = new FileLedger(opts.ledger ?? DEFAULT_LEDGER_FILE);
  const token = opts.token ?? process.env.AGENTGUARD_TOKEN;
  const port = Number.parseInt(opts.port, 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid port: ${opts.port}`);

  if (!LOOPBACK.has(opts.host) && !token && !opts.insecure) {
    throw new Error(
      `Refusing to listen on ${opts.host} without a token: anyone who can reach it could authorize transactions.\n` +
        `    Set AGENTGUARD_TOKEN (or --token), or pass --insecure if you really mean it.`,
    );
  }

  const ttlMinutes = Number(opts.approvalTtl);
  if (!(ttlMinutes > 0 && ttlMinutes <= 24 * 60)) throw new Error(`Invalid --approval-ttl: ${opts.approvalTtl} (minutes, up to 1440)`);
  if (opts.notify && !/^https?:\/\//.test(opts.notify)) throw new Error("--notify must be an http(s) URL");
  const configured = opts.operatorToken ?? process.env.AGENTGUARD_OPERATOR_TOKEN;
  const operatorToken = opts.approvals === false ? undefined : configured || randomBytes(24).toString("base64url");
  const approvals = new ApprovalQueue(policy, ledger, {
    ttlMs: ttlMinutes * 60_000,
    onRequest: (a) => {
      console.log(`  ${pc.yellow("◆ needs a human")}  ${pc.bold(a.id)}  ${what(a)}`);
      console.log(pc.dim(`    agentguard approve ${a.id}   or   agentguard deny ${a.id}   · expires in ${ttlMinutes} min`));
      if (opts.notify) notify(opts.notify, a).catch((e: Error) => console.log(pc.yellow(`    could not notify: ${e.message}`)));
    },
  });

  const server = createAgentGuardServer({
    policy,
    ledger,
    token,
    operatorToken,
    approvals,
    loopbackOnly: LOOPBACK.has(opts.host),
    offline: opts.offline,
    onDecision: (v, route) => {
      const time = new Date().toLocaleTimeString("en-GB", { hour12: false });
      const human = route === "approve" ? "approved by human" : route === "deny" ? "denied by human" : undefined;
      const why = human ?? v.findings.find((f) => f.effect !== "none")?.title;
      console.log(
        `  ${pc.dim(time)}  ${pc.dim(route.padEnd(9))} ${decisionColor(v.decision)(pc.bold(v.decision.padEnd(8)))} ${fmtEth(v.tx.value).padEnd(11)} ${clean(v.label ?? v.tx.to)}${why ? pc.dim(` · ${why}`) : ""}`,
      );
    },
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, opts.host, resolve);
  });
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const base = `http://${opts.host.includes(":") ? `[${opts.host}]` : opts.host}:${actualPort}`;

  console.log(banner("authorization server"));
  console.log(`  ${pc.green("●")} listening on ${pc.bold(base)}`);
  console.log(pc.dim(`  policy  ${opts.policy}  ·  ledger  ${ledger.path} (${ledger.size} entries)  ·  auth  ${token ? "bearer token" : "none (localhost only)"}`));
  console.log("");
  console.log(`  ${pc.cyan("POST")} /v1/authorize   ${pc.dim("evaluate + record (counts toward daily spend)")}`);
  console.log(`  ${pc.cyan("POST")} /v1/inspect     ${pc.dim("dry run, nothing recorded")}`);
  console.log(`  ${pc.cyan("GET ")} /v1/spend       ${pc.dim("?wallet=0x… approved spend, last 24h")}`);
  console.log(`  ${pc.cyan("GET ")} /v1/ledger      ${pc.dim("audit trail")}`);
  console.log(`  ${pc.cyan("GET ")} /v1/policy`);
  if (operatorToken) {
    console.log(`  ${pc.cyan("GET ")} /v1/approvals/:id  ${pc.dim("?wait=30 outcome of a REVIEW")}`);
    console.log("");
    if (configured) console.log(pc.dim("  human approvals on · operator token from your configuration"));
    else {
      console.log(`  ${pc.yellow("human approvals on")} ${pc.dim("· in another terminal, never in your agent's environment:")}`);
      console.log(`  export AGENTGUARD_OPERATOR_TOKEN=${operatorToken}`);
    }
  }
  console.log("");
  console.log(pc.dim(`  try:  curl -s ${base}/v1/authorize -d @examples/transactions/01-permitted-swap.json${token ? ' -H "Authorization: Bearer $AGENTGUARD_TOKEN"' : ""}`));
  console.log("");

  await new Promise<void>((resolve) => {
    const stop = () => server.close(() => resolve());
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  console.log(pc.dim("\n  server stopped\n"));
  return 0;
}
