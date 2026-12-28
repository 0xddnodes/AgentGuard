import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { ApprovalQueue, txDigest } from "../src/core/approvals.js";
import { authorize, MemoryLedger } from "../src/core/ledger.js";
import { parsePolicyYaml } from "../src/core/policy.js";
import { ATTACKS, DEMO, DEMO_POLICY_YAML, SCENARIOS } from "../src/demo/scenarios.js";
import { createAgentGuardServer, type ServerOptions } from "../src/server.js";
import { clean } from "../src/ui/render.js";

const policy = parsePolicyYaml(DEMO_POLICY_YAML);
const from = DEMO.agentWallet;
const pay = (eth: string) => ({ from, to: DEMO.stranger, value: `${eth} ETH` });
const deposit = (eth: string) => ({ from, to: DEMO.weth, value: `${eth} ETH`, data: "0xd0e30db0" as const });

async function queued(tx = pay("0.05"), opts = {}) {
  const ledger = new MemoryLedger();
  const queue = new ApprovalQueue(policy, ledger, opts);
  const { verdict } = await authorize(tx, policy, ledger, { offline: true });
  return { ledger, queue, verdict, approval: queue.request(tx, verdict)! };
}

describe("approval queue", () => {
  it("approving records the spend and links it to the request", async () => {
    const { ledger, queue, approval } = await queued();
    expect(ledger.spentInWindow(from)).toBe(0n);
    const { entry } = await queue.approve(approval.id, "known vendor");
    expect(entry).toMatchObject({ decision: "APPROVE", source: "human", approvalId: approval.id, note: "known vendor" });
    expect(ledger.spentInWindow(from)).toBe(50_000_000_000_000_000n);
  });

  it("denying records a REJECT and spends nothing", async () => {
    const { ledger, queue, approval } = await queued();
    await queue.deny(approval.id);
    expect(queue.get(approval.id)?.status).toBe("denied");
    expect(ledger.list(1)[0]?.decision).toBe("REJECT");
    expect(ledger.spentInWindow(from)).toBe(0n);
  });

  it("a human can't approve past the daily cap, even if it fit when requested", async () => {
    const { ledger, queue, approval } = await queued();
    for (let i = 0; i < 4; i++) await authorize(deposit("0.05"), policy, ledger, { offline: true });
    await expect(queue.approve(approval.id)).rejects.toThrow(/Daily spending limit exceeded/);
    expect(queue.get(approval.id)?.status).toBe("pending");
  });

  it("racing approvals can't jointly overspend", async () => {
    const ledger = new MemoryLedger();
    const queue = new ApprovalQueue(policy, ledger);
    const ids = [];
    for (let i = 0; i < 6; i++) {
      const tx = { ...pay("0.05"), chainId: i + 1 }; // distinct transactions
      ids.push(queue.request(tx, (await authorize(tx, policy, ledger, { offline: true })).verdict)!.id);
    }
    const results = await Promise.allSettled(ids.map((id) => queue.approve(id)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(4);
  });

  it("works exactly once", async () => {
    const { queue, approval, ledger } = await queued();
    const r = await Promise.allSettled([queue.approve(approval.id), queue.approve(approval.id), queue.deny(approval.id)]);
    expect(r.map((x) => x.status)).toEqual(["fulfilled", "rejected", "rejected"]);
    expect(ledger.list().filter((e) => e.source === "human")).toHaveLength(1);
  });

  it("expires: silence is a no", async () => {
    let now = new Date("2026-12-28T10:00:00Z");
    const { queue, approval } = await queued(pay("0.01"), { ttlMs: 60_000, now: () => now });
    now = new Date("2026-12-28T10:01:00Z");
    expect(queue.get(approval.id)?.status).toBe("expired");
    await expect(queue.approve(approval.id)).rejects.toThrow(/already expired/);
  });

  it("asking again returns the same request, and notifies once", async () => {
    let asked = 0;
    const { queue, approval, verdict } = await queued(pay("0.01"), { onRequest: () => asked++ });
    expect(queue.request({ ...pay("0.01"), label: "please?" }, verdict)?.id).toBe(approval.id);
    expect(asked).toBe(1);
  });

  it("stops queueing when full", async () => {
    const { queue, verdict } = await queued(pay("0.01"), { maxPending: 1 });
    expect(queue.request(pay("0.02"), verdict)).toBeUndefined();
  });

  it("changing the transaction after asking changes nothing that was approved", async () => {
    const tx = pay("0.01");
    const { queue, approval } = await queued(tx);
    tx.value = "0.05 ETH";
    const { entry } = await queue.approve(approval.id);
    expect(entry.value).toBe("10000000000000000");
  });

  it("the digest covers what a transaction does, not how it's described", () => {
    const d = txDigest(pay("0.01"));
    expect(txDigest({ ...pay("0.01"), value: "10000000000000000", label: "x" })).toBe(d);
    for (const other of [pay("0.02"), { ...pay("0.01"), to: DEMO.drainer }, { ...pay("0.01"), chainId: 1 }, { ...pay("0.01"), data: "0xdeadbeef" as const }])
      expect(txDigest(other)).not.toBe(d);
  });
});

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

async function start(extra: Partial<ServerOptions> = {}) {
  const ledger = new MemoryLedger();
  server = createAgentGuardServer({ policy, ledger, offline: true, token: "agent", operatorToken: "human", ...extra });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  const call = async (method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const ask = async () => (await call("POST", "/v1/authorize", "agent", ATTACKS[1]!.tx)).body.approval;
  return { ledger, call, ask, port };
}

describe("approvals over HTTP", () => {
  it("REVIEW returns a request; REJECT and APPROVE don't", async () => {
    const { call, ask } = await start();
    expect(await ask()).toMatchObject({ status: "pending", digest: txDigest(ATTACKS[1]!.tx) });
    expect((await call("POST", "/v1/authorize", "agent", SCENARIOS[2]!.tx)).body.approval).toBeNull();
    expect((await call("POST", "/v1/authorize", "agent", SCENARIOS[0]!.tx)).body.approval).toBeNull();
    expect((await call("POST", "/v1/inspect", "agent", ATTACKS[1]!.tx)).body.approval).toBeNull();
  });

  it("the agent can't approve itself", async () => {
    const { call, ask } = await start();
    const { id } = await ask();
    for (const token of ["agent", undefined, "wrong"])
      expect([401, 403]).toContain((await call("POST", `/v1/approvals/${id}/approve`, token)).status);
    expect((await call("GET", "/v1/approvals", "agent")).status).toBe(403);
    expect((await call("GET", `/v1/approvals/${id}`, "agent")).body.status).toBe("pending");
  });

  it("holds when the agent side has no token at all", async () => {
    const { call, ask } = await start({ token: undefined });
    const { id } = await ask();
    expect((await call("POST", `/v1/approvals/${id}/approve`)).status).toBe(403);
  });

  it("refuses to start when both tokens are the same", () => {
    expect(() => createAgentGuardServer({ policy, ledger: new MemoryLedger(), token: "same", operatorToken: "same" })).toThrow(/must differ/);
  });

  it("a waiting agent hears back as soon as a human decides", async () => {
    const { call, ask } = await start();
    const { id } = await ask();
    const t0 = Date.now();
    const waiting = call("GET", `/v1/approvals/${id}?wait=30`, "agent");
    await new Promise((r) => setTimeout(r, 50));
    expect((await call("POST", `/v1/approvals/${id}/approve`, "human", { note: "ok" })).status).toBe(200);
    expect((await waiting).body).toMatchObject({ status: "approved", note: "ok" });
    expect(Date.now() - t0).toBeLessThan(3000);
    expect((await call("POST", `/v1/approvals/${id}/deny`, "human")).status).toBe(409);
  });

  it("is off without an operator token", async () => {
    const { call } = await start({ operatorToken: undefined });
    expect((await call("POST", "/v1/authorize", "agent", ATTACKS[1]!.tx)).body.approval).toBeNull();
    expect((await call("GET", "/v1/approvals", "agent")).status).toBe(404);
  });
});

describe("browser protection", () => {
  it("refuses requests sent by a web page", async () => {
    const { call, ledger } = await start({ token: undefined });
    expect((await call("POST", "/v1/authorize", undefined, SCENARIOS[0]!.tx, { origin: "https://evil.example" })).status).toBe(403);
    expect(ledger.size).toBe(0);
  });

  it("refuses rebound hostnames when local-only", async () => {
    const { port } = await start({ token: undefined, loopbackOnly: true });
    const status = (host: string) =>
      new Promise((resolve, reject) => {
        request({ port, host: "127.0.0.1", path: "/v1/policy", headers: { host } }, (r) => resolve(r.resume().statusCode)).on("error", reject).end();
      });
    expect(await status("evil.example")).toBe(403);
    expect(await status(`localhost:${port}`)).toBe(200);
  });
});

it("agent text can't smuggle terminal escape codes", () => {
  expect(clean("safe\x1b[2J\x1b[1A\u202Etxt")).toBe("safe[2J[1Atxt");
});
