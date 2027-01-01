import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { ApprovalError, ApprovalQueue, type Approval, type ApprovalStatus } from "./core/approvals.js";
import { authorize, type MemoryLedger } from "./core/ledger.js";
import type { Policy } from "./core/policy.js";
import type { ProposedTransaction, Verdict } from "./core/types.js";
import { verdictToObject } from "./ui/render.js";
import { VERSION } from "./version.js";

/**
 * AgentGuard Server: a local authorization endpoint any agent, in any
 * language, can call before it signs.
 *
 *   POST /v1/authorize   evaluate + record in the ledger (counts toward spend)
 *   POST /v1/inspect     evaluate only (dry run, nothing recorded)
 *   GET  /v1/spend       ?wallet=0x… → approved spend in the last 24h
 *   GET  /v1/ledger      ?limit=N → recent decisions (audit trail)
 *   GET  /v1/approvals/:id  ?wait=30 → a REVIEW's outcome, long-polling
 *
 * Operator only (a separate token the agent must never hold):
 *   GET  /v1/approvals              ?status=pending
 *   POST /v1/approvals/:id/approve  {"note"?: string}
 *   POST /v1/approvals/:id/deny     {"note"?: string}
 *
 *   GET  /v1/policy      what the loaded policy enforces
 *   GET  /healthz
 */

export interface ServerOptions {
  policy: Policy;
  ledger: MemoryLedger;
  /** Require `Authorization: Bearer <token>` on every /v1 route. */
  token?: string;
  /**
   * Lets a human decide REVIEW verdicts. Without it approvals are off and REVIEW
   * is final. Must differ from `token`, or the agent could approve itself.
   */
  operatorToken?: string;
  approvals?: ApprovalQueue;
  /** Only answer requests addressed to localhost (blocks DNS rebinding). */
  loopbackOnly?: boolean;
  /** Never call an LLM. */
  offline?: boolean;
  maxBodyBytes?: number;
  /** Called after every authorization, e.g. for logging. */
  onDecision?: (v: Verdict, route: "authorize" | "inspect" | "approve" | "deny") => void;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  const data = JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(data);
};

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, `Body larger than ${limit} bytes`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const MAX_WAIT_SECONDS = 60;

export function approvalToObject(a: Approval, full = false): Record<string, unknown> {
  const v = verdictToObject(a.verdict);
  return {
    id: a.id,
    status: a.status,
    digest: a.digest,
    createdAt: a.createdAt,
    expiresAt: a.expiresAt,
    resolvedAt: a.resolvedAt ?? null,
    note: a.note ?? null,
    ...(full ? { tx: a.tx, verdict: v } : {}),
  };
}

function checkToken(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization ?? "";
  const given = Buffer.from(header.startsWith("Bearer ") ? header.slice(7) : "");
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function policySummary(p: Policy) {
  return {
    network: p.network,
    account: p.account ?? null,
    address: p.address ?? null,
    maxTransaction: p.maxTransaction?.toString() ?? null,
    maxDailySpend: p.maxDailySpend?.toString() ?? null,
    allowedContracts: p.allowedContracts,
    blockedContracts: p.blockedContracts,
    allowUnlimitedApprovals: p.allowUnlimitedApprovals,
    requireHumanForUnknownContracts: p.requireHumanForUnknownContracts,
    allowOpaqueCalldata: p.allowOpaqueCalldata,
    blockedFunctions: p.blockedFunctions,
    enforceSelfRecipient: p.enforceSelfRecipient,
    allowedRecipients: p.allowedRecipients,
    requireHumanForUnknownRecipients: p.requireHumanForUnknownRecipients,
    tokenLimits: p.tokenLimits,
    ai: { enabled: p.ai.enabled, provider: p.ai.provider, canEscalate: p.ai.canEscalate },
  };
}

export function createAgentGuardServer(opts: ServerOptions): Server {
  const limit = opts.maxBodyBytes ?? 256 * 1024;
  if (opts.operatorToken !== undefined && !opts.operatorToken) throw new Error("The operator token can't be empty.");
  if (opts.operatorToken && opts.operatorToken === opts.token)
    throw new Error("The operator token must differ from the agent token, or the agent could approve its own transactions.");
  const approvals = opts.operatorToken ? (opts.approvals ?? new ApprovalQueue(opts.policy, opts.ledger)) : undefined;

  const approvalRoutes = async (req: IncomingMessage, res: ServerResponse, url: URL, isOperator: boolean) => {
    if (!approvals) throw new HttpError(404, "Human approvals are off: no operator token is configured");
    const [, id, action] = /^\/v1\/approvals(?:\/([^/]+)(?:\/(approve|deny))?)?$/.exec(url.pathname) ?? [];
    const operatorOnly = () => {
      if (!isOperator) throw new HttpError(403, "Only the operator token can do this");
    };

    if (!id) {
      if (url.pathname !== "/v1/approvals") throw new HttpError(404, "Not found");
      operatorOnly();
      if (req.method !== "GET") throw new HttpError(405, `Method ${req.method} not allowed`);
      const status = (url.searchParams.get("status") ?? undefined) as ApprovalStatus | undefined;
      return json(res, 200, { approvals: approvals.list(status).map((a) => approvalToObject(a, true)) });
    }
    if (!action) {
      if (req.method !== "GET") throw new HttpError(405, `Method ${req.method} not allowed`);
      const wait = Math.min(MAX_WAIT_SECONDS, Math.max(0, Number(url.searchParams.get("wait") ?? 0) || 0));
      const a = await approvals.wait(id, wait * 1000);
      if (!a) throw new HttpError(404, `No approval request ${id}`);
      return json(res, 200, approvalToObject(a, isOperator));
    }

    operatorOnly();
    if (req.method !== "POST") throw new HttpError(405, `Method ${req.method} not allowed`);
    const raw = await readBody(req, limit);
    let note: string | undefined;
    try {
      const body = raw ? (JSON.parse(raw) as { note?: unknown }) : {};
      note = typeof body?.note === "string" ? body.note.slice(0, 500) : undefined;
    } catch {
      throw new HttpError(400, "Body must be JSON");
    }
    try {
      const { approval, entry } = await approvals[action as "approve" | "deny"](id, note);
      opts.onDecision?.(approval.verdict, action as "approve" | "deny");
      return json(res, 200, { ...approvalToObject(approval, true), ledgerEntryId: entry.id });
    } catch (e) {
      if (e instanceof ApprovalError) throw new HttpError(e.code === "not-found" ? 404 : 409, e.message);
      throw e;
    }
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const route = `${req.method} ${url.pathname}`;

    if (route === "GET /healthz") return json(res, 200, { ok: true, version: VERSION });
    if (!url.pathname.startsWith("/v1/")) throw new HttpError(404, "Not found");
    // Agents aren't browsers. Without this, any web page you visit could call a localhost server.
    if (req.headers.origin !== undefined) throw new HttpError(403, "Browser requests are not allowed");
    if (opts.loopbackOnly && !LOOPBACK_HOST.test(req.headers.host ?? "")) throw new HttpError(403, "Unexpected Host header");
    const isOperator = !!opts.operatorToken && checkToken(req, opts.operatorToken);
    if (opts.token && !isOperator && !checkToken(req, opts.token)) throw new HttpError(401, "Missing or invalid bearer token");
    if (url.pathname.startsWith("/v1/approvals")) return approvalRoutes(req, res, url, isOperator);

    switch (route) {
      case "POST /v1/authorize":
      case "POST /v1/inspect": {
        const raw = await readBody(req, limit);
        let tx: ProposedTransaction;
        try {
          tx = JSON.parse(raw);
        } catch {
          throw new HttpError(400, "Body must be a JSON transaction object");
        }
        if (!tx || typeof tx !== "object" || Array.isArray(tx)) throw new HttpError(400, "Body must be a single JSON transaction object");
        const record = url.pathname === "/v1/authorize";
        let result;
        try {
          result = await authorize(tx, opts.policy, opts.ledger, { offline: opts.offline, record, source: "server" });
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
        opts.onDecision?.(result.verdict, record ? "authorize" : "inspect");
        const approval = record && result.verdict.decision === "REVIEW" ? approvals?.request(tx, result.verdict) : undefined;
        return json(res, 200, {
          ...verdictToObject(result.verdict),
          ledgerEntryId: result.entry?.id ?? null,
          approval: approval ? approvalToObject(approval) : null,
        });
      }
      case "GET /v1/spend": {
        const wallet = url.searchParams.get("wallet");
        if (!wallet || !/^0x[0-9a-fA-F]{40}$/.test(wallet)) throw new HttpError(400, "Pass ?wallet=0x… (20-byte address)");
        const tokens = opts.ledger.tokensInWindow(wallet);
        return json(res, 200, {
          wallet: wallet.toLowerCase(),
          spent24h: opts.ledger.spentInWindow(wallet).toString(),
          maxDailySpend: opts.policy.maxDailySpend?.toString() ?? null,
          // Raw units, like the wei above. Only tokens the policy limits.
          tokens: opts.policy.tokenLimits.map((t) => ({
            address: t.address,
            symbol: t.symbol,
            decimals: t.decimals,
            spent24h: (tokens[t.address.toLowerCase()] ?? 0n).toString(),
            maxDailySpend: t.maxDailySpend?.toString() ?? null,
          })),
        });
      }
      case "GET /v1/ledger": {
        const n = Math.min(500, Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "50", 10) || 50));
        return json(res, 200, { entries: opts.ledger.list(n), total: opts.ledger.size });
      }
      case "GET /v1/policy":
        return json(res, 200, policySummary(opts.policy));
      default: {
        const known = ["/v1/authorize", "/v1/inspect", "/v1/spend", "/v1/ledger", "/v1/policy"].includes(url.pathname);
        throw known ? new HttpError(405, `Method ${req.method} not allowed`) : new HttpError(404, "Not found");
      }
    }
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) return res.end();
      if (e instanceof HttpError) return json(res, e.status, { error: e.message });
      json(res, 500, { error: "Internal error" });
    });
  });
  // Release long-polling agents so shutdown doesn't hang on them.
  const close = server.close.bind(server);
  server.close = (cb) => {
    approvals?.close();
    return close(cb);
  };
  return server;
}
