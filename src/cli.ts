#!/usr/bin/env node
import { existsSync } from "node:fs";
import { Command } from "commander";
import pc from "picocolors";
import { demoCommand } from "./commands/demo.js";
import { initCommand } from "./commands/init.js";
import { inspectCommand } from "./commands/inspect.js";
import { ledgerCommand } from "./commands/ledger.js";
import { serveCommand } from "./commands/serve.js";
import { policyCommand } from "./commands/policy.js";
import { simulateCommand } from "./commands/simulate.js";
import { DEFAULT_POLICY_FILE } from "./core/policy.js";
import { banner } from "./ui/render.js";
import { VERSION } from "./version.js";

if (existsSync(".env")) {
  try {
    process.loadEnvFile(".env");
  } catch {
    /* ignore malformed .env */
  }
}

const run = (fn: (...a: any[]) => Promise<number> | number) =>
  async (...args: any[]) => {
    try {
      process.exitCode = await fn(...args);
    } catch (e) {
      console.error(pc.red(`\n  ✖ ${(e as Error).message}\n`));
      process.exitCode = 1;
    }
  };

const program = new Command()
  .name("agentguard")
  .description("The security checkpoint between autonomous AI agents and the blockchain.")
  .version(VERSION, "-v, --version")
  .addHelpText("beforeAll", banner())
  .addHelpText(
    "after",
    `
${pc.bold("Exit codes")}  0 APPROVE · 2 REVIEW · 3 REJECT · 1 error

${pc.bold("Examples")}
  $ agentguard init
  $ agentguard inspect examples/transactions/03-unlimited-approval.json --policy examples/agentguard.yaml
  $ cat tx.json | agentguard inspect - --json
  $ agentguard simulate examples/transactions --policy examples/agentguard.yaml
  $ agentguard serve --policy examples/agentguard.yaml
  $ agentguard inspect tx.json --ledger
  $ agentguard demo
`,
  );

program
  .command("init")
  .description("Create an agentguard.yaml wallet policy (interactive)")
  .option("-y, --yes", "skip prompts and write safe defaults")
  .option("-f, --force", "overwrite an existing policy")
  .option("-o, --output <file>", "where to write the policy", DEFAULT_POLICY_FILE)
  .action(run((opts) => initCommand(opts)));

program
  .command("inspect")
  .description("Decode a proposed transaction, analyze intent and enforce the policy")
  .argument("[files...]", "transaction JSON file(s) or directory; '-' reads stdin")
  .option("-p, --policy <file>", "policy file", DEFAULT_POLICY_FILE)
  .option("--json", "machine-readable output (for agents & CI)")
  .option("--offline", "never call an LLM; use the built-in analyzer")
  .option("--spent <amount>", "amount already spent today, e.g. '0.1 ETH'")
  .option("--ledger [file]", "track spend + record decisions in a persistent ledger (default .agentguard/ledger.jsonl)")
  .action(run((files, opts) => inspectCommand(files, opts)));

program
  .command("simulate")
  .description("Replay a sequence of agent transactions with stateful spend limits")
  .argument("<files...>", "transaction JSON file(s), arrays, or a directory")
  .option("-p, --policy <file>", "policy file", DEFAULT_POLICY_FILE)
  .option("--rpc <url>", "also dry-run each tx with eth_call against this RPC (or AGENTGUARD_RPC_URL)")
  .option("--spent <amount>", "starting spend for today, e.g. '0.1 ETH'")
  .option("--json", "machine-readable output")
  .option("--offline", "never call an LLM; use the built-in analyzer")
  .option("-V, --verbose", "print the full report for every step")
  .action(run((files, opts) => simulateCommand(files, opts)));

program
  .command("serve")
  .description("Run a local authorization API your agents call before signing")
  .option("-p, --policy <file>", "policy file", DEFAULT_POLICY_FILE)
  .option("--port <port>", "port to listen on", "8787")
  .option("--host <host>", "interface to bind", "127.0.0.1")
  .option("--ledger <file>", "ledger file (default .agentguard/ledger.jsonl)")
  .option("--token <token>", "require this bearer token (or set AGENTGUARD_TOKEN)")
  .option("--offline", "never call an LLM; use the built-in analyzer")
  .option("--insecure", "allow binding a non-loopback host without a token")
  .action(run((opts) => serveCommand(opts)));

program
  .command("ledger")
  .description("Show recorded decisions and rolling 24h spend per wallet")
  .option("--file <file>", "ledger file (default .agentguard/ledger.jsonl)")
  .option("-n, --limit <n>", "how many recent decisions to show", "20")
  .option("-p, --policy <file>", "policy file (to show the daily cap)", DEFAULT_POLICY_FILE)
  .option("--json", "machine-readable output")
  .action(run((opts) => ledgerCommand(opts)));

program
  .command("policy")
  .description("Validate and summarize a policy file")
  .option("-p, --policy <file>", "policy file", DEFAULT_POLICY_FILE)
  .action(run((opts) => policyCommand(opts)));

program
  .command("demo")
  .description("Watch AgentGuard stop a misbehaving agent (no setup needed)")
  .option("--fast", "no pauses")
  .option("--offline", "never call an LLM; use the built-in analyzer")
  .action(run((opts) => demoCommand(opts)));

program.parseAsync();
