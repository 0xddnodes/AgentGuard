import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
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
 *   GET  /v1/policy      what the loaded policy enforces
 *   GET  /healthz
 */

export interface ServerOptions {
  policy: Policy;
  ledger: MemoryLedger;
  /** Require `Authorization: Bearer <token>` on every /v1 route. */
  token?: string;
  /** Never call an LLM. */
  offline?: boolean;
  maxBodyBytes?: number;
  /** Called after every authorization, e.g. for logging. */
  onDecision?: (v: Verdict, route: "authorize" | "inspect") => void;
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
    maxTransaction: p.maxTransaction?.toString() ?? null,
    maxDailySpend: p.maxDailySpend?.toString() ?? null,
    allowedContracts: p.allowedContracts,
    blockedContracts: p.blockedContracts,
    allowUnlimitedApprovals: p.allowUnlimitedApprovals,
    requireHumanForUnknownContracts: p.requireHumanForUnknownContracts,
    allowOpaqueCalldata: p.allowOpaqueCalldata,
    ai: { enabled: p.ai.enabled, provider: p.ai.provider, canEscalate: p.ai.canEscalate },
  };
}

export function createAgentGuardServer(opts: ServerOptions): Server {
  const limit = opts.maxBodyBytes ?? 256 * 1024;

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const route = `${req.method} ${url.pathname}`;

    if (route === "GET /healthz") return json(res, 200, { ok: true, version: VERSION });
    if (!url.pathname.startsWith("/v1/")) throw new HttpError(404, "Not found");
    if (opts.token && !checkToken(req, opts.token)) throw new HttpError(401, "Missing or invalid bearer token");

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
        return json(res, 200, { ...verdictToObject(result.verdict), ledgerEntryId: result.entry?.id ?? null });
      }
      case "GET /v1/spend": {
        const wallet = url.searchParams.get("wallet");
        if (!wallet || !/^0x[0-9a-fA-F]{40}$/.test(wallet)) throw new HttpError(400, "Pass ?wallet=0x… (20-byte address)");
        return json(res, 200, {
          wallet: wallet.toLowerCase(),
          spent24h: opts.ledger.spentInWindow(wallet).toString(),
          maxDailySpend: opts.policy.maxDailySpend?.toString() ?? null,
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

  return createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) return res.end();
      if (e instanceof HttpError) return json(res, e.status, { error: e.message });
      json(res, 500, { error: "Internal error" });
    });
  });
}
