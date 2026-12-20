import { describe, expect, it } from "vitest";
import { encodeFunctionData, maxUint256, parseAbi, parseEther, type Hex } from "viem";
import { evaluate } from "../src/core/engine.js";
import { decodeTransaction } from "../src/core/decoder.js";
import { parsePolicyYaml } from "../src/core/policy.js";
import { DEMO, DEMO_POLICY_YAML } from "../src/demo/scenarios.js";

const policy = parsePolicyYaml(DEMO_POLICY_YAML);

const erc20 = parseAbi(["function approve(address spender, uint256 amount)"]);
const router = parseAbi([
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline)",
]);
const multicallAbi = parseAbi(["function multicall(bytes[] data)"]);
const multicallDeadlineAbi = parseAbi(["function multicall(uint256 deadline, bytes[] data)"]);

const approve = (spender: `0x${string}`, amount: bigint) =>
  encodeFunctionData({ abi: erc20, functionName: "approve", args: [spender, amount] });
const swapTo = (to: `0x${string}`) =>
  encodeFunctionData({
    abi: router,
    functionName: "swapExactETHForTokens",
    args: [1n, [DEMO.weth, DEMO.usdc], to, 1_900_000_000n],
  });
const batch = (calls: Hex[]) => encodeFunctionData({ abi: multicallAbi, functionName: "multicall", args: [calls] });

const tx = (data: Hex, value = 0n) => ({ from: DEMO.agentWallet, to: DEMO.dexRouter, data, value: value.toString() });
const rules = (v: ReturnType<typeof evaluate>) => v.findings.map((f) => f.rule);

describe("multicall inspection", () => {
  it("decodes every inner call", () => {
    const d = decodeTransaction(tx(batch([swapTo(DEMO.agentWallet), approve(DEMO.dexRouter, 1000n)])));
    expect(d.category).toBe("multicall");
    expect(d.calls?.map((c) => c.functionName)).toEqual(["swapExactETHForTokens", "approve"]);
  });

  it("approves a benign batch", () => {
    const v = evaluate(tx(batch([swapTo(DEMO.agentWallet)]), parseEther("0.01")), policy);
    expect(v.decision).toBe("APPROVE");
  });

  it("rejects an unlimited approval hidden inside a batch", () => {
    const v = evaluate(tx(batch([approve(DEMO.drainer, maxUint256)])), policy);
    expect(v.decision).toBe("REJECT");
    expect(rules(v)).toContain("unlimited-approval");
    expect(v.findings.find((f) => f.rule === "unlimited-approval")?.detail).toMatch(/call #1/);
  });

  it("rejects a redirected swap hidden after a legit one", () => {
    const v = evaluate(tx(batch([swapTo(DEMO.agentWallet), swapTo(DEMO.drainer)]), parseEther("0.01")), policy);
    expect(v.decision).toBe("REJECT");
    expect(rules(v)).toContain("recipient-redirect");
  });

  it("supports the multicall(deadline, data) variant", () => {
    const data = encodeFunctionData({
      abi: multicallDeadlineAbi,
      functionName: "multicall",
      args: [1_900_000_000n, [approve(DEMO.drainer, maxUint256)]],
    });
    expect(evaluate(tx(data), policy).decision).toBe("REJECT");
  });

  it("inspects nested batches", () => {
    const v = evaluate(tx(batch([batch([approve(DEMO.drainer, maxUint256)])])), policy);
    expect(v.decision).toBe("REJECT");
    expect(v.findings.find((f) => f.rule === "unlimited-approval")?.detail).toMatch(/call #1\.1/);
  });

  it("sends undecodable inner calls to review", () => {
    const v = evaluate(tx(batch([swapTo(DEMO.agentWallet), "0xdeadbeef"])), policy);
    expect(v.decision).toBe("REVIEW");
    expect(rules(v)).toContain("opaque-calldata");
  });

  it("fails closed when batches are nested too deep", () => {
    let data = approve(DEMO.dexRouter, 1n);
    for (let i = 0; i < 5; i++) data = batch([data]);
    const v = evaluate(tx(data), policy);
    expect(rules(v)).toContain("batch-too-deep");
    expect(v.decision).not.toBe("APPROVE");
  });
});
