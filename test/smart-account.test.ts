import { describe, expect, it } from "vitest";
import { encodeFunctionData, maxUint256, parseAbi, parseEther, type Address, type Hex } from "viem";
import { evaluate } from "../src/core/engine.js";
import { compilePolicy, parsePolicyYaml } from "../src/core/policy.js";
import { DEMO, DEMO_POLICY_YAML } from "../src/demo/scenarios.js";

// The agent's ERC-4337 smart account is DEMO.agentWallet; DEMO.agentSigner is the key that drives it.
const policy = parsePolicyYaml(DEMO_POLICY_YAML);

const account = parseAbi([
  "function execute(address dest, uint256 value, bytes func)",
  "function executeBatch(address[] dest, uint256[] value, bytes[] func)",
]);
const erc20 = parseAbi(["function approve(address spender, uint256 amount)"]);
const router = parseAbi([
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline)",
]);

const swap = (to: Address) =>
  encodeFunctionData({ abi: router, functionName: "swapExactETHForTokens", args: [1n, [DEMO.weth, DEMO.usdc], to, 1_900_000_000n] });
const approve = (spender: Address, amount: bigint) =>
  encodeFunctionData({ abi: erc20, functionName: "approve", args: [spender, amount] });
const execute = (dest: Address, value: bigint, func: Hex) =>
  encodeFunctionData({ abi: account, functionName: "execute", args: [dest, value, func] });
const executeBatch = (calls: [Address, bigint, Hex][]) =>
  encodeFunctionData({
    abi: account,
    functionName: "executeBatch",
    args: [calls.map((c) => c[0]), calls.map((c) => c[1]), calls.map((c) => c[2])],
  });
const viaAccount = (data: Hex) => ({ from: DEMO.agentSigner, to: DEMO.agentWallet, data });
const rules = (v: ReturnType<typeof evaluate>) => v.findings.map((f) => f.rule);

describe("smart account execution (ERC-4337)", () => {
  it("approves a normal swap routed through the agent's account", () => {
    const v = evaluate(viaAccount(execute(DEMO.dexRouter, parseEther("0.02"), swap(DEMO.agentWallet))), policy);
    expect(v.decision).toBe("APPROVE");
    expect(v.tx.value).toBe(parseEther("0.02"));
  });

  it("counts ETH sent by inner calls against the per-transaction limit", () => {
    const v = evaluate(viaAccount(execute(DEMO.dexRouter, parseEther("0.15"), swap(DEMO.agentWallet))), policy);
    expect(v.decision).toBe("REJECT");
    expect(rules(v)).toContain("max-transaction");
  });

  it("sums value across a batch", () => {
    const data = executeBatch([
      [DEMO.dexRouter, parseEther("0.04"), swap(DEMO.agentWallet)],
      [DEMO.dexRouter, parseEther("0.04"), swap(DEMO.agentWallet)],
    ]);
    const v = evaluate(viaAccount(data), policy);
    expect(v.tx.value).toBe(parseEther("0.08"));
    expect(rules(v)).toContain("max-transaction");
  });

  it("rejects an unlimited approval smuggled into a batch", () => {
    const data = executeBatch([
      [DEMO.dexRouter, parseEther("0.01"), swap(DEMO.agentWallet)],
      [DEMO.usdc, 0n, approve(DEMO.drainer, maxUint256)],
    ]);
    const v = evaluate(viaAccount(data), policy);
    expect(v.decision).toBe("REJECT");
    expect(v.findings.find((f) => f.rule === "unlimited-approval")?.detail).toMatch(/call #2/);
  });

  it("checks inner call targets against the allowlist and blocklist", () => {
    expect(evaluate(viaAccount(execute(DEMO.unknownVault, 0n, "0xdeadbeef")), policy).decision).toBe("REVIEW");
    expect(evaluate(viaAccount(execute(DEMO.drainer, 0n, "0x")), policy).decision).toBe("REJECT");
  });

  it("checks plain ETH sends from the account", () => {
    const v = evaluate(viaAccount(execute(DEMO.drainer, parseEther("0.01"), "0x")), policy);
    expect(rules(v)).toContain("blocked-contract");
  });

  it("treats execute() on a contract that isn't the agent's account as unknown", () => {
    const v = evaluate({ from: DEMO.agentSigner, to: DEMO.unknownVault, data: execute(DEMO.dexRouter, 0n, swap(DEMO.agentWallet)) }, policy);
    expect(rules(v)).toContain("unknown-contract");
    expect(v.decision).not.toBe("APPROVE");
  });

  it("requires swap output to return to the smart account", () => {
    const v = evaluate(viaAccount(execute(DEMO.dexRouter, parseEther("0.01"), swap(DEMO.drainer))), policy);
    expect(rules(v)).toContain("recipient-redirect");
  });

  it("rejects an invalid account address in the policy", () => {
    expect(() => compilePolicy({ wallet: { account: "0x123" } })).toThrow(/Invalid wallet.account/);
  });
});
