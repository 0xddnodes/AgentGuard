import { createHash, randomUUID } from "node:crypto";
import { decodeTransaction } from "./decoder.js";
import { evaluate } from "./engine.js";
import { spendContext, spendingWallet, type LedgerEntry, type MemoryLedger } from "./ledger.js";
import type { Policy } from "./policy.js";
import type { ProposedTransaction, Verdict } from "./types.js";

/**
 * Human-in-the-loop approvals. A REVIEW verdict becomes a pending request that
 * a person approves or denies. Three properties matter:
 *
 *  - A human can approve a REVIEW. Nobody can approve a REJECT: hard limits are
 *    checked again at approval time, against the spend as it is *now*.
 *  - An approval covers one exact transaction, identified by its digest, once.
 *  - Silence is a no. Requests expire, and a restart drops them.
 */

export const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_MAX_PENDING = 50;
/** Resolved requests kept in memory so agents can still poll the outcome. */
const KEEP_RESOLVED = 500;

export type ApprovalStatus = "pending" | "approved" | "denied" | "expired";

export interface Approval {
  id: string;
  status: ApprovalStatus;
  /** Fingerprint of the exact transaction. Sign only a transaction with this digest. */
  digest: string;
  createdAt: string;
  expiresAt: string;
  resolvedAt?: string;
  note?: string;
  tx: ProposedTransaction;
  verdict: Verdict;
}

export class ApprovalError extends Error {
  constructor(
    readonly code: "not-found" | "not-pending" | "policy-reject",
    message: string,
  ) {
    super(message);
  }
}

/** Covers everything that changes what a transaction does; ignores labels and stated intent. */
export function txDigest(tx: ProposedTransaction): string {
  const d = decodeTransaction(tx);
  const parts = [d.chainId ?? "", d.from ?? "", d.to, d.value.toString(), tx.data ?? "0x"];
  return "0x" + createHash("sha256").update(parts.join("|").toLowerCase()).digest("hex");
}

export interface ApprovalQueueOptions {
  ttlMs?: number;
  maxPending?: number;
  /** Called once per new request, e.g. to notify a person. */
  onRequest?: (a: Approval) => void;
  /** Injectable clock, for tests. */
  now?: () => Date;
}

export class ApprovalQueue {
  private items = new Map<string, Approval>();
  private waiters = new Map<string, Set<() => void>>();
  private readonly ttlMs: number;
  private readonly maxPending: number;
  private readonly now: () => Date;

  constructor(
    private readonly policy: Policy,
    private readonly ledger: MemoryLedger,
    private readonly opts: ApprovalQueueOptions = {},
  ) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_APPROVAL_TTL_MS;
    this.maxPending = opts.maxPending ?? DEFAULT_MAX_PENDING;
    this.now = opts.now ?? (() => new Date());
  }

  /**
   * Queue a REVIEW verdict for a human. Asking twice for the same transaction
   * returns the request already waiting, so a looping agent can't spam its way
   * to a yes. Returns undefined when the queue is full: the verdict stays REVIEW.
   */
  request(tx: ProposedTransaction, verdict: Verdict): Approval | undefined {
    if (verdict.decision !== "REVIEW") throw new Error("Only REVIEW verdicts can be sent for human approval.");
    const digest = txDigest(tx);
    const pending = this.list("pending");
    const existing = pending.find((a) => a.digest === digest);
    if (existing) return existing;
    if (pending.length >= this.maxPending) return undefined;

    const now = this.now();
    const approval: Approval = {
      id: randomUUID().slice(0, 8),
      status: "pending",
      digest,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.ttlMs).toISOString(),
      tx: structuredClone(tx),
      verdict,
    };
    this.items.set(approval.id, approval);
    this.prune();
    this.opts.onRequest?.(approval);
    return approval;
  }

  get(id: string): Approval | undefined {
    const a = this.items.get(id);
    if (a) this.expire(a);
    return a;
  }

  /** Oldest first. */
  list(status?: ApprovalStatus): Approval[] {
    const all = [...this.items.values()];
    all.forEach((a) => this.expire(a));
    return status ? all.filter((a) => a.status === status) : all;
  }

  /** Approve a pending request. Every hard limit is checked again first. */
  approve(id: string, note?: string): Promise<{ approval: Approval; entry: LedgerEntry }> {
    // Same lock as authorize(): approving must not race other spending past the cap.
    return this.ledger.exclusive(async () => {
      const a = this.mustBePending(id);
      const now = this.now();
      const fresh = evaluate(a.tx, this.policy, spendContext(this.ledger, spendingWallet(decodeTransaction(a.tx)), now));
      const block = fresh.findings.find((f) => f.effect === "reject");
      if (block) throw new ApprovalError("policy-reject", `Policy no longer allows this: ${block.title}. ${block.detail}`);
      const verdict: Verdict = { ...fresh, decision: "APPROVE", analysis: a.verdict.analysis };
      const entry = this.ledger.record(verdict, "human", now, { approvalId: a.id, note });
      a.verdict = verdict;
      this.resolve(a, "approved", now, note);
      return { approval: a, entry };
    });
  }

  deny(id: string, note?: string): Promise<{ approval: Approval; entry: LedgerEntry }> {
    return this.ledger.exclusive(async () => {
      const a = this.mustBePending(id);
      const now = this.now();
      const verdict: Verdict = { ...a.verdict, decision: "REJECT" };
      const entry = this.ledger.record(verdict, "human", now, { approvalId: a.id, note });
      a.verdict = verdict;
      this.resolve(a, "denied", now, note);
      return { approval: a, entry };
    });
  }

  /** Resolves when the request is decided or expired, or after `ms`, whichever is first. */
  async wait(id: string, ms: number): Promise<Approval | undefined> {
    const a = this.get(id);
    if (!a || a.status !== "pending" || ms <= 0) return a;
    const untilExpiry = Date.parse(a.expiresAt) - this.now().getTime();
    await new Promise<void>((done) => {
      const set = this.waiters.get(id) ?? new Set();
      const finish = () => {
        clearTimeout(timer);
        set.delete(finish);
        if (!set.size) this.waiters.delete(id);
        done();
      };
      const timer = setTimeout(finish, Math.max(0, Math.min(ms, untilExpiry)) + 1);
      set.add(finish);
      this.waiters.set(id, set);
    });
    return this.get(id);
  }

  /** Release everyone waiting, e.g. on shutdown. */
  close(): void {
    for (const set of [...this.waiters.values()]) for (const w of [...set]) w();
  }

  private mustBePending(id: string): Approval {
    const a = this.get(id);
    if (!a) throw new ApprovalError("not-found", `No approval request ${id}.`);
    if (a.status !== "pending") throw new ApprovalError("not-pending", `Request ${id} is already ${a.status}.`);
    return a;
  }

  private expire(a: Approval): void {
    if (a.status === "pending" && this.now().getTime() >= Date.parse(a.expiresAt)) this.resolve(a, "expired", this.now());
  }

  private resolve(a: Approval, status: ApprovalStatus, now: Date, note?: string): void {
    a.status = status;
    a.resolvedAt = now.toISOString();
    if (note) a.note = note;
    for (const w of [...(this.waiters.get(a.id) ?? [])]) w();
  }

  private prune(): void {
    const done = [...this.items.values()].filter((a) => a.status !== "pending");
    for (const a of done.slice(0, Math.max(0, done.length - KEEP_RESOLVED))) this.items.delete(a.id);
  }
}
