import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFunctionData, parseAbi, parseEther } from "viem";
import { authorize, FileLedger, MemoryLedger, spendingWallet } from "../src/core/ledger.js";
import { parsePolicyYaml } from "../src/core/policy.js";
import { DEMO, DEMO_POLICY_YAML, SCENARIOS } from "../src/demo/scenarios.js";

const policy = parsePolicyYaml(DEMO_POLICY_YAML);
const send = (eth: string) => ({ from: DEMO.agentWallet, to: DEMO.weth, value: `${eth} ETH`, data: "0xd0e30db0" as const }); // WETH deposit()
const at = (iso: string) => new Date(iso);
const tmp = () => join(mkdtempSync(join(tmpdir(), "agentguard-")), "ledger.jsonl");

describe("daily spend across separate calls", () => {
  it("enforces max_daily_spend across calls (the gap this ledger closes)", async () => {
    const ledger = new MemoryLedger();
    const opts = { offline: true, now: at("2026-12-21T10:00:00Z") };
    for (let i = 0; i < 4; i++) {
      const { verdict } = await authorize(send("0.05"), policy, ledger, opts);
      expect(verdict.decision).toBe("APPROVE");
    }
    // 0.2 ETH spent: the cap. The fifth call must fail.
    const { verdict } = await authorize(send("0.01"), policy, ledger, opts);
    expect(verdict.decision).toBe("REJECT");
    expect(verdict.findings.map((f) => f.rule)).toContain("max-daily-spend");
  });

  it("uses a rolling 24h window, not a midnight reset", async () => {
    const ledger = new MemoryLedger();
    await authorize(send("0.05"), policy, ledger, { offline: true, now: at("2026-12-21T23:00:00Z") });
    await authorize(send("0.05"), policy, ledger, { offline: true, now: at("2026-12-21T23:10:00Z") });
    await authorize(send("0.05"), policy, ledger, { offline: true, now: at("2026-12-21T23:20:00Z") });
    await authorize(send("0.05"), policy, ledger, { offline: true, now: at("2026-12-21T23:30:00Z") });
    // Just after midnight: still within 24h of the earlier spend.
    expect((await authorize(send("0.01"), policy, ledger, { offline: true, now: at("2026-12-22T00:05:00Z") })).verdict.decision).toBe("REJECT");
    // A day later the window has rolled past.
    expect(ledger.spentInWindow(DEMO.agentWallet, at("2026-12-22T23:31:00Z"))).toBe(0n);
  });

  it("only counts approved transactions", async () => {
    const ledger = new MemoryLedger();
    await authorize(send("0.15"), policy, ledger, { offline: true }); // over per-tx limit → REJECT
    expect(ledger.size).toBe(1);
    expect(ledger.spentInWindow(DEMO.agentWallet)).toBe(0n);
  });

  it("tracks wallets separately", async () => {
    const ledger = new MemoryLedger();
    await authorize(send("0.05"), policy, ledger, { offline: true });
    expect(ledger.spentInWindow(DEMO.agentWallet)).toBe(parseEther("0.05"));
    expect(ledger.spentInWindow(DEMO.agentSigner)).toBe(0n);
  });

  it("dry runs are not recorded", async () => {
    const ledger = new MemoryLedger();
    const { entry } = await authorize(send("0.05"), policy, ledger, { offline: true, record: false });
    expect(entry).toBeUndefined();
    expect(ledger.size).toBe(0);
  });

  it("charges smart-account spend to the account, not the signer", async () => {
    const abi = parseAbi(["function execute(address dest, uint256 value, bytes func)"]);
    const data = encodeFunctionData({ abi, functionName: "execute", args: [DEMO.weth, parseEther("0.05"), "0xd0e30db0"] });
    const ledger = new MemoryLedger();
    await authorize({ from: DEMO.agentSigner, to: DEMO.agentWallet, data }, policy, ledger, { offline: true });
    expect(spendingWallet({ category: "account-execute", to: DEMO.agentWallet, from: DEMO.agentSigner })).toBe(DEMO.agentWallet.toLowerCase());
    expect(ledger.spentInWindow(DEMO.agentWallet)).toBe(parseEther("0.05"));
    expect(ledger.spentInWindow(DEMO.agentSigner)).toBe(0n);
  });
});

describe("concurrency", () => {
  it("does not let parallel requests overspend the daily cap", async () => {
    const ledger = new MemoryLedger();
    // 10 requests of 0.05 ETH at once; the 0.2 ETH cap allows exactly 4.
    const results = await Promise.all(
      Array.from({ length: 10 }, () => authorize(send("0.05"), policy, ledger, { offline: true })),
    );
    const approved = results.filter((r) => r.verdict.decision === "APPROVE").length;
    expect(approved).toBe(4);
    expect(ledger.spentInWindow(DEMO.agentWallet)).toBe(parseEther("0.2"));
  });

  it("keeps working after a failed authorization", async () => {
    const ledger = new MemoryLedger();
    await expect(authorize({ to: "0xnope" } as never, policy, ledger, { offline: true })).rejects.toThrow();
    expect((await authorize(send("0.01"), policy, ledger, { offline: true })).verdict.decision).toBe("APPROVE");
  });
});

describe("file ledger", () => {
  it("persists across restarts", async () => {
    const path = tmp();
    const a = new FileLedger(path);
    await authorize(send("0.05"), policy, a, { offline: true });
    await authorize(SCENARIOS[2]!.tx, policy, a, { offline: true }); // REJECT, recorded for audit
    const b = new FileLedger(path);
    expect(b.size).toBe(2);
    expect(b.spentInWindow(DEMO.agentWallet)).toBe(parseEther("0.05"));
    expect(b.list(1)[0]!.decision).toBe("REJECT");
    expect(b.list(1)[0]!.rules).toContain("unlimited-approval");
  });

  it("writes one JSON object per line", async () => {
    const path = tmp();
    const l = new FileLedger(path);
    await authorize(send("0.01"), policy, l, { offline: true });
    await authorize(send("0.01"), policy, l, { offline: true });
    const lines = readFileSync(path, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!).decision).toBe("APPROVE");
  });

  it("skips corrupt lines instead of crashing", () => {
    const path = tmp();
    writeFileSync(path, 'not json\n{"wallet":"0xabc","value":"5","ts":"2026-12-21T00:00:00Z","decision":"APPROVE"}\n{"half":\n');
    const l = new FileLedger(path);
    expect(l.size).toBe(1);
    expect(l.skipped).toBe(2);
  });
});
