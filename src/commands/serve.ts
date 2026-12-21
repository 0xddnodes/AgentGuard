import pc from "picocolors";
import { fmtEth } from "../core/amount.js";
import { DEFAULT_LEDGER_FILE, FileLedger } from "../core/ledger.js";
import { loadPolicy } from "../core/policy.js";
import { createAgentGuardServer } from "../server.js";
import { banner, decisionColor } from "../ui/render.js";

export interface ServeOptions {
  policy: string;
  port: string;
  host: string;
  ledger?: string;
  token?: string;
  offline?: boolean;
  insecure?: boolean;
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

  const server = createAgentGuardServer({
    policy,
    ledger,
    token,
    offline: opts.offline,
    onDecision: (v, route) => {
      const time = new Date().toLocaleTimeString("en-GB", { hour12: false });
      const why = v.findings.find((f) => f.effect !== "none")?.title;
      console.log(
        `  ${pc.dim(time)}  ${pc.dim(route.padEnd(9))} ${decisionColor(v.decision)(pc.bold(v.decision.padEnd(8)))} ${fmtEth(v.tx.value).padEnd(11)} ${v.label ?? v.tx.to}${why ? pc.dim(` · ${why}`) : ""}`,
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
