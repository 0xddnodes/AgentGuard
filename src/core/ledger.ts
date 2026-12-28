import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { analyze } from "./analyzer.js";
import { decodeTransaction } from "./decoder.js";
import { applyAnalysis, evaluate } from "./engine.js";
import type { Policy } from "./policy.js";
import type { TokenAmounts } from "./tokens.js";
import type { Decision, DecodedTransaction, EvaluationContext, ProposedTransaction, Verdict } from "./types.js";

/**
 * The ledger remembers every decision AgentGuard makes. It does two jobs:
 *  1. Spend tracking: approved value over a rolling 24h window, per wallet,
 *     so `max_daily_spend` holds across separate calls and restarts.
 *  2. Audit trail: an append-only record of every APPROVE / REVIEW / REJECT.
 */

export const DEFAULT_LEDGER_FILE = ".agentguard/ledger.jsonl";
export const SPEND_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface LedgerEntry {
  id: string;
  ts: string;
  /** Wallet whose funds this transaction spends (lowercase). */
  wallet: string;
  decision: Decision;
  /** Total native value in wei, as a string. */
  value: string;
  /** Tokens spent, raw units as strings, keyed by lowercase token address. */
  tokens?: Record<string, string>;
  to: string;
  label?: string;
  intent?: string;
  riskScore: number;
  rules: string[];
  source: string;
  /** Set when a human decided this one. */
  approvalId?: string;
  note?: string;
}

/**
 * The wallet whose funds move. For a smart-account `execute`, value leaves the
 * account (the tx target), not the key that signed the call.
 */
export function spendingWallet(tx: Pick<DecodedTransaction, "category" | "to" | "from">): string {
  if (tx.category === "account-execute") return tx.to.toLowerCase();
  return (tx.from ?? "unknown").toLowerCase();
}

export class MemoryLedger {
  protected entries: LedgerEntry[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  /**
   * Run `fn` with exclusive access to the ledger. Authorizations read spend,
   * evaluate, then record. Without this, two concurrent requests could both
   * fit under the daily cap that only one of them should.
   */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Value approved for `wallet` in the 24h before `now`. */
  spentInWindow(wallet: string, now: Date = new Date()): bigint {
    return this.approvedInWindow(wallet, now).reduce((sum, e) => sum + BigInt(e.value), 0n);
  }

  /** Tokens approved for `wallet` in the 24h before `now`. */
  tokensInWindow(wallet: string, now: Date = new Date()): TokenAmounts {
    const out: TokenAmounts = {};
    for (const e of this.approvedInWindow(wallet, now))
      for (const [t, n] of Object.entries(e.tokens ?? {})) out[t] = (out[t] ?? 0n) + BigInt(n);
    return out;
  }

  private approvedInWindow(wallet: string, now: Date): LedgerEntry[] {
    const since = now.getTime() - SPEND_WINDOW_MS;
    const w = wallet.toLowerCase();
    return this.entries.filter(
      (e) => e.decision === "APPROVE" && e.wallet === w && Date.parse(e.ts) > since && Date.parse(e.ts) <= now.getTime(),
    );
  }

  record(v: Verdict, source: string, now: Date = new Date(), extra: Pick<LedgerEntry, "approvalId" | "note"> = {}): LedgerEntry {
    const tokens = Object.entries(v.tokenSpend).map(([t, n]) => [t, n.toString()]);
    const entry: LedgerEntry = {
      id: randomUUID(),
      ts: now.toISOString(),
      wallet: spendingWallet(v.tx),
      decision: v.decision,
      value: v.tx.value.toString(),
      ...(tokens.length ? { tokens: Object.fromEntries(tokens) } : {}),
      to: v.tx.to,
      label: v.label,
      intent: v.intent,
      riskScore: v.riskScore,
      rules: [...new Set(v.findings.map((f) => f.rule))],
      source,
      ...extra,
    };
    this.append(entry);
    return entry;
  }

  /** Most recent first. */
  list(limit = 50): LedgerEntry[] {
    return this.entries.slice(-limit).reverse();
  }

  get size(): number {
    return this.entries.length;
  }

  protected append(entry: LedgerEntry): void {
    this.entries.push(entry);
  }
}

const isAmount = (x: unknown) => typeof x === "string" && /^\d+$/.test(x);

/** JSONL file ledger: one decision per line, append-only, survives restarts. */
export class FileLedger extends MemoryLedger {
  readonly path: string;
  /** Lines that could not be parsed when the file was loaded. */
  readonly skipped: number = 0;

  constructor(path = DEFAULT_LEDGER_FILE) {
    super();
    this.path = resolve(path);
    if (existsSync(this.path)) {
      let skipped = 0;
      for (const line of readFileSync(this.path, "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line) as LedgerEntry;
          if (typeof e.wallet === "string" && typeof e.ts === "string" && isAmount(e.value) && Object.values(e.tokens ?? {}).every(isAmount)) this.entries.push(e);
          else skipped++;
        } catch {
          skipped++;
        }
      }
      this.skipped = skipped;
    }
  }

  protected override append(entry: LedgerEntry): void {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, JSON.stringify(entry) + "\n");
    super.append(entry);
  }
}

/** What `wallet` has already spent, in the shape the policy engine expects. */
export function spendContext(ledger: MemoryLedger, wallet: string, now?: Date): Required<EvaluationContext> {
  return { spentToday: ledger.spentInWindow(wallet, now), tokensSpentToday: ledger.tokensInWindow(wallet, now) };
}

export interface AuthorizeOptions {
  offline?: boolean;
  /** Record the decision in the ledger (default true). Set false for dry runs. */
  record?: boolean;
  source?: string;
  now?: Date;
}

/**
 * Full authorization: look up today's spend for the paying wallet, run the
 * policy engine and AI analysis, then record the decision.
 */
export async function authorize(
  input: ProposedTransaction,
  policy: Policy,
  ledger: MemoryLedger,
  opts: AuthorizeOptions = {},
): Promise<{ verdict: Verdict; entry?: LedgerEntry }> {
  return ledger.exclusive(async () => {
    const wallet = spendingWallet(decodeTransaction(input));
    let verdict = evaluate(input, policy, spendContext(ledger, wallet, opts.now));
    verdict = applyAnalysis(verdict, await analyze(verdict, policy, { offline: opts.offline }), policy);
    const entry = opts.record === false ? undefined : ledger.record(verdict, opts.source ?? "sdk", opts.now);
    return { verdict, entry };
  });
}
