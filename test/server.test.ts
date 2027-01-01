import { afterEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { encodeFunctionData, parseAbi } from "viem";
import { MemoryLedger } from "../src/core/ledger.js";
import { compilePolicy, parsePolicyYaml } from "../src/core/policy.js";
import { DEMO, DEMO_POLICY_YAML, SCENARIOS } from "../src/demo/scenarios.js";
import { createAgentGuardServer, type ServerOptions } from "../src/server.js";

const policy = parsePolicyYaml(DEMO_POLICY_YAML);
let server: Server | undefined;

async function start(extra: Partial<ServerOptions> = {}) {
  const ledger = new MemoryLedger();
  server = createAgentGuardServer({ policy, ledger, offline: true, ...extra });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  const call = (path: string, init: RequestInit = {}) => fetch(base + path, init);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    call(path, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers });
  return { ledger, call, post };
}

afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

describe("agentguard serve", () => {
  it("reports health without auth", async () => {
    const { call } = await start({ token: "secret" });
    const res = await call("/healthz");
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it("authorizes, records, and returns the verdict", async () => {
    const { post, ledger } = await start();
    const res = await post("/v1/authorize", SCENARIOS[0]!.tx);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.decision).toBe("APPROVE");
    expect(body.ledgerEntryId).toMatch(/[0-9a-f-]{36}/);
    expect(ledger.size).toBe(1);
  });

  it("rejects the drainer approval", async () => {
    const { post } = await start();
    const body = await (await post("/v1/authorize", SCENARIOS[2]!.tx)).json();
    expect(body.decision).toBe("REJECT");
    expect(body.findings.map((f: { rule: string }) => f.rule)).toContain("unlimited-approval");
  });

  it("dry-runs on /v1/inspect without recording", async () => {
    const { post, ledger } = await start();
    const body = await (await post("/v1/inspect", SCENARIOS[0]!.tx)).json();
    expect(body.decision).toBe("APPROVE");
    expect(body.ledgerEntryId).toBeNull();
    expect(ledger.size).toBe(0);
  });

  it("enforces the daily cap across requests and exposes spend", async () => {
    const { post, call } = await start();
    const tx = { from: DEMO.agentWallet, to: DEMO.weth, value: "0.05 ETH", data: "0xd0e30db0" };
    const decisions = [];
    for (let i = 0; i < 5; i++) decisions.push((await (await post("/v1/authorize", tx)).json()).decision);
    expect(decisions).toEqual(["APPROVE", "APPROVE", "APPROVE", "APPROVE", "REJECT"]);
    const spend = await (await call(`/v1/spend?wallet=${DEMO.agentWallet}`)).json();
    expect(spend.spent24h).toBe("200000000000000000");
    expect(spend.maxDailySpend).toBe("200000000000000000");
  });

  it("serves the ledger and policy", async () => {
    const { post, call } = await start();
    await post("/v1/authorize", SCENARIOS[0]!.tx);
    const ledger = await (await call("/v1/ledger?limit=5")).json();
    expect(ledger.total).toBe(1);
    expect(ledger.entries[0].decision).toBe("APPROVE");
    const p = await (await call("/v1/policy")).json();
    expect(p.maxTransaction).toBe("50000000000000000");
    expect(p.account).toBe(DEMO.agentWallet);
  });

  it("reports token spend next to ETH spend", async () => {
    const { post, call } = await start();
    const data = encodeFunctionData({
      abi: parseAbi(["function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)"]),
      args: [40_000_000n, 0n, [DEMO.usdc, DEMO.weth], DEMO.agentWallet, 1n],
    });
    const tx = { from: DEMO.agentWallet, to: SCENARIOS[0]!.tx.to, data };
    expect((await (await post("/v1/authorize", tx)).json()).decision).toBe("APPROVE");
    const spend = await (await call(`/v1/spend?wallet=${DEMO.agentWallet}`)).json();
    expect(spend.spent24h).toBe("0");
    expect(spend.tokens).toEqual([
      { address: policy.tokenLimits[0]!.address, symbol: "USDC", decimals: 6, spent24h: "40000000", maxDailySpend: "1000000000" },
    ]);
  });

  it("reports every permission the policy enforces", async () => {
    const strict = compilePolicy({ wallet: { address: DEMO.agentWallet }, permissions: { blocked_functions: ["setApprovalForAll"] } });
    const { call } = await start({ policy: strict });
    const p = await (await call("/v1/policy")).json();
    expect(p.address).toBe(DEMO.agentWallet);
    expect(p.blockedFunctions).toEqual(["setApprovalForAll"]);
    expect(p.enforceSelfRecipient).toBe(true);
  });

  it("requires the bearer token when configured", async () => {
    const { post } = await start({ token: "s3cret-token" });
    expect((await post("/v1/authorize", SCENARIOS[0]!.tx)).status).toBe(401);
    expect((await post("/v1/authorize", SCENARIOS[0]!.tx, { authorization: "Bearer wrong-token!" })).status).toBe(401);
    expect((await post("/v1/authorize", SCENARIOS[0]!.tx, { authorization: "Bearer s3cret-token" })).status).toBe(200);
  });

  it("returns clear 4xx errors", async () => {
    const { post, call } = await start();
    expect((await post("/v1/authorize", "{not json")).status).toBe(400);
    expect((await post("/v1/authorize", [SCENARIOS[0]!.tx])).status).toBe(400);
    const bad = await post("/v1/authorize", { to: "0x123" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/Invalid to address/);
    expect((await call("/v1/spend?wallet=nope")).status).toBe(400);
    expect((await call("/v1/authorize")).status).toBe(405);
    expect((await call("/v1/nothing")).status).toBe(404);
  });

  it("refuses oversized bodies", async () => {
    const { post } = await start({ maxBodyBytes: 1024 });
    const res = await post("/v1/authorize", { to: DEMO.weth, label: "x".repeat(4096) }).catch(() => undefined);
    expect(res === undefined || res.status === 413).toBe(true);
  });
});
