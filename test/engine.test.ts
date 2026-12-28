import { describe, expect, it } from "vitest";
import { encodeFunctionData, parseAbi, parseEther } from "viem";
import { applyAnalysis, evaluate } from "../src/core/engine.js";
import { decodeTransaction } from "../src/core/decoder.js";
import { offlineAnalysis } from "../src/core/analyzer.js";
import { parsePolicyAmount, parseTxValue } from "../src/core/amount.js";
import { compilePolicy, parsePolicyYaml } from "../src/core/policy.js";
import { renderPolicy, DEFAULT_ANSWERS } from "../src/commands/init.js";
import { ATTACKS, DEMO, DEMO_POLICY_YAML, SCENARIOS } from "../src/demo/scenarios.js";

const policy = parsePolicyYaml(DEMO_POLICY_YAML);
const rules = (v: ReturnType<typeof evaluate>) => v.findings.map((f) => f.rule);

describe("demo scenarios", () => {
  for (const s of [...SCENARIOS, ...ATTACKS]) {
    it(`${s.file} → ${s.expect}`, () => {
      const v = evaluate(s.tx, policy);
      expect(v.decision).toBe(s.expect);
    });
  }
});

describe("spending limits", () => {
  it("rejects when the daily cap would be exceeded", () => {
    const v = evaluate({ to: DEMO.agentWallet, value: "0.04 ETH" }, policy, { spentToday: parseEther("0.18") });
    expect(v.decision).toBe("REJECT");
    expect(rules(v)).toContain("max-daily-spend");
  });

  it("approves at exactly the per-tx limit", () => {
    expect(evaluate({ from: DEMO.agentSigner, to: DEMO.agentWallet, value: "0.05 ETH" }, policy).decision).toBe("APPROVE");
  });
});

describe("approvals", () => {
  const erc20 = parseAbi(["function approve(address spender, uint256 amount)"]);
  it("allows a bounded approval to an allowlisted spender", () => {
    const data = encodeFunctionData({ abi: erc20, functionName: "approve", args: [DEMO.dexRouter, 100_000_000n] });
    const v = evaluate({ to: DEMO.usdc, data }, policy);
    expect(v.decision).toBe("APPROVE");
    expect(v.tx.approval?.unlimited).toBe(false);
  });

  it("flags setApprovalForAll as an all-assets approval", () => {
    const abi = parseAbi(["function setApprovalForAll(address operator, bool approved)"]);
    const data = encodeFunctionData({ abi, functionName: "setApprovalForAll", args: [DEMO.dexRouter, true] });
    const tx = decodeTransaction({ to: DEMO.usdc, data });
    expect(tx.approval?.allAssets).toBe(true);
    expect(evaluate({ to: DEMO.usdc, data }, policy).decision).toBe("REJECT");
  });

  it("allows unlimited approvals only when the policy says so", () => {
    const lenient = compilePolicy({
      permissions: { allowed_contracts: [DEMO.usdc, DEMO.dexRouter], allow_unlimited_approvals: true },
    });
    const data = encodeFunctionData({ abi: erc20, functionName: "approve", args: [DEMO.dexRouter, 2n ** 256n - 1n] });
    expect(evaluate({ to: DEMO.usdc, data }, lenient).decision).toBe("APPROVE");
  });
});

describe("unknown contracts", () => {
  it("hard-rejects when human review is disabled", () => {
    const strict = compilePolicy({ permissions: { require_human_for_unknown_contracts: false, allow_opaque_calldata: true } });
    const v = evaluate({ to: DEMO.unknownVault, data: "0xdeadbeef" }, strict);
    expect(v.decision).toBe("REJECT");
  });
});

describe("AI can only escalate", () => {
  it("escalates APPROVE → REVIEW on intent mismatch", () => {
    const v = evaluate({ from: DEMO.agentSigner, to: DEMO.agentWallet, value: "0.01 ETH", agent: { intent: "swap ETH for USDC" } }, policy);
    expect(v.decision).toBe("APPROVE");
    const out = applyAnalysis(v, offlineAnalysis(v, policy), policy);
    expect(out.decision).toBe("REVIEW");
    expect(out.findings.at(-1)?.source).toBe("ai");
  });

  it("never downgrades a REJECT", () => {
    const v = evaluate(SCENARIOS[2]!.tx, policy);
    const out = applyAnalysis(v, { provider: "openai", summary: "looks fine", risks: [], intentMatch: "match", escalate: false }, policy);
    expect(out.decision).toBe("REJECT");
  });
});

describe("parsing", () => {
  it("parses amounts", () => {
    expect(parsePolicyAmount("0.05 ETH")).toBe(parseEther("0.05"));
    expect(parsePolicyAmount(0.2)).toBe(parseEther("0.2"));
    expect(parseTxValue("1000")).toBe(1000n);
    expect(parseTxValue("0x10")).toBe(16n);
    expect(parseTxValue("1 gwei")).toBe(1_000_000_000n);
  });

  it("init template round-trips through the policy loader", () => {
    const p = parsePolicyYaml(renderPolicy(DEFAULT_ANSWERS));
    expect(p.maxTransaction).toBe(parseEther("0.05"));
    expect(p.requireHumanForUnknownContracts).toBe(true);
  });

  it("rejects invalid policies with a readable error", () => {
    expect(() => compilePolicy({ permissions: { allowed_contracts: ["0xnope"] } })).toThrow(/Invalid allowed_contracts/);
  });
});
