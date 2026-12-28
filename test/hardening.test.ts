import { describe, expect, it } from "vitest";
import { encodeFunctionData, parseAbi, type Hex } from "viem";
import { describe as describeTx } from "../src/core/analyzer.js";
import { evaluate } from "../src/core/engine.js";
import { authorize, MemoryLedger } from "../src/core/ledger.js";
import { compilePolicy, parsePolicyYaml } from "../src/core/policy.js";
import { fmtToken, parseTokenAmount } from "../src/core/tokens.js";
import { ATTACKS, DEMO, DEMO_POLICY_YAML } from "../src/demo/scenarios.js";

const policy = parsePolicyYaml(DEMO_POLICY_YAML);
const abi = parseAbi([
  "function transfer(address to, uint256 amount)",
  "function transferFrom(address from, address to, uint256 amount)",
  "function approve(address spender, uint256 amount)",
  "function multicall(bytes[] data)",
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline)",
  "function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params)",
]);
const usdc = (n: number) => BigInt(n) * 10n ** 6n;
const rules = (v: { findings: { rule: string }[] }) => v.findings.map((f) => f.rule);
const from = DEMO.agentWallet;
const transfer = (to: `0x${string}`, n: number): Hex => encodeFunctionData({ abi, functionName: "transfer", args: [to, usdc(n)] });
const sell = (n: number): Hex =>
  encodeFunctionData({ abi, functionName: "swapExactTokensForETH", args: [usdc(n), 0n, [DEMO.usdc, DEMO.weth], from, 1n] });

describe("payments to unknown recipients", () => {
  it("does not approve a token transfer to a stranger just because the token is allowlisted", () => {
    const v = evaluate({ from, to: DEMO.usdc, data: transfer(DEMO.stranger, 10) }, policy);
    expect(v.decision).toBe("REVIEW");
    expect(rules(v)).toContain("unknown-recipient");
  });

  it("covers native transfers, transferFrom and calls inside a batch", () => {
    expect(evaluate({ from, to: DEMO.stranger, value: "0.01 ETH" }, policy).decision).toBe("REVIEW");
    const pull = encodeFunctionData({ abi, functionName: "transferFrom", args: [from, DEMO.stranger, usdc(1)] });
    expect(evaluate({ from, to: DEMO.usdc, data: pull }, policy).decision).toBe("REVIEW");
    const batch = encodeFunctionData({ abi, functionName: "multicall", args: [[transfer(DEMO.stranger, 1)]] });
    expect(rules(evaluate({ from, to: DEMO.usdc, data: batch }, policy))).toContain("unknown-recipient");
  });

  it("approves allowlisted recipients and the agent's own wallet", () => {
    const p = compilePolicy({
      permissions: { allowed_contracts: [DEMO.usdc], allowed_recipients: [{ address: DEMO.stranger, label: "Data provider" }] },
    });
    expect(evaluate({ from, to: DEMO.usdc, data: transfer(DEMO.stranger, 10) }, p).decision).toBe("APPROVE");
    expect(evaluate({ from, to: DEMO.usdc, data: transfer(from, 10) }, p).decision).toBe("APPROVE");
  });

  it("an allowed recipient is not an allowed contract", () => {
    const p = compilePolicy({ permissions: { allowed_recipients: [DEMO.unknownVault] } });
    expect(rules(evaluate({ from, to: DEMO.unknownVault, data: "0xdeadbeef" }, p))).toContain("unknown-contract");
  });
});

describe("sender checks", () => {
  const swap = encodeFunctionData({ abi, functionName: "swapExactETHForTokens", args: [0n, [DEMO.weth, DEMO.usdc], DEMO.stranger, 1n] });

  it("leaving out `from` no longer hides a redirected swap", () => {
    const v = evaluate({ to: DEMO.dexRouter, value: "0.02 ETH", data: swap }, policy);
    expect(v.decision).toBe("REVIEW");
    expect(rules(v)).toContain("missing-sender");
  });

  it("leaving out `from` no longer starts a fresh daily budget", () => {
    const v = evaluate({ to: DEMO.weth, value: "0.05 ETH", data: "0xd0e30db0" }, policy);
    expect(rules(v)).toContain("missing-sender");
  });

  it("wallet.address locks the policy to one wallet", () => {
    const p = compilePolicy({ wallet: { address: from }, permissions: { allowed_contracts: [DEMO.weth] } });
    const tx = { to: DEMO.weth, value: "0.01 ETH", data: "0xd0e30db0" as const };
    expect(evaluate({ ...tx, from }, p).decision).toBe("APPROVE");
    expect(rules(evaluate({ ...tx, from: DEMO.stranger }, p))).toContain("wrong-sender");
  });
});

describe("transaction values", () => {
  it.each([-1, -1e15, 5.5, 1e18, Number.NaN])("refuses the JSON number %s", (value) => {
    expect(() => evaluate({ from, to: DEMO.weth, value: value as never }, policy)).toThrow(/Invalid transaction value/);
  });

  it("a negative value can't hand budget back", async () => {
    const ledger = new MemoryLedger();
    await expect(authorize({ from, to: DEMO.weth, value: -1000 as never }, policy, ledger, { offline: true })).rejects.toThrow();
    expect(ledger.size).toBe(0);
  });
});

describe("token limits", () => {
  it("rejects over the per-transaction limit, approves at exactly the limit", () => {
    expect(evaluate({ from, to: DEMO.dexRouter, data: sell(500) }, policy).decision).toBe("APPROVE");
    const v = evaluate({ from, to: DEMO.dexRouter, data: sell(501) }, policy);
    expect(v.decision).toBe("REJECT");
    expect(v.findings[0]?.detail).toBe("501 USDC is above the per-transaction limit of 500 USDC.");
  });

  it("holds the daily cap across calls, independently of ETH", async () => {
    const ledger = new MemoryLedger();
    const tx = { from, to: DEMO.dexRouter, data: sell(400) };
    const out = [];
    for (let i = 0; i < 3; i++) out.push((await authorize(tx, policy, ledger, { offline: true })).verdict.decision);
    expect(out).toEqual(["APPROVE", "APPROVE", "REJECT"]);
    expect(ledger.tokensInWindow(from)).toEqual({ [DEMO.usdc.toLowerCase()]: usdc(800) });
    expect(ledger.spentInWindow(from)).toBe(0n);
  });

  it("adds up every call in a batch", () => {
    const data = encodeFunctionData({ abi, functionName: "multicall", args: [[sell(300), sell(300)]] });
    expect(rules(evaluate({ from, to: DEMO.dexRouter, data }, policy))).toContain("token-limit");
  });

  it("1 wei of ETH does not hide a V3 token swap", () => {
    const params = { tokenIn: DEMO.usdc, tokenOut: DEMO.weth, fee: 500, recipient: from, amountIn: usdc(900), amountOutMinimum: 0n, sqrtPriceLimitX96: 0n };
    const data = encodeFunctionData({ abi, functionName: "exactInputSingle", args: [params] });
    expect(evaluate({ from, to: DEMO.dexRouter, value: "1", data }, policy).decision).toBe("REJECT");
  });

  it("applies to approvals below the 'unlimited' threshold", () => {
    const data = encodeFunctionData({ abi, functionName: "approve", args: [DEMO.dexRouter, usdc(1_000_000)] });
    const v = evaluate({ from, to: DEMO.usdc, data }, policy);
    expect(v.decision).toBe("REJECT");
    expect(v.findings.map((f) => f.title)).toContain("Approval exceeds USDC limit");
  });

  it("parses and formats token amounts", () => {
    expect(parseTokenAmount("1,250.5 USDC", "USDC", 6)).toBe(1_250_500_000n);
    expect(fmtToken(1_250_500_000n, { symbol: "USDC", decimals: 6 })).toBe("1,250.5 USDC");
    expect(() => parseTokenAmount("5 ETH", "USDC", 6)).toThrow(/not in USDC/);
    expect(() => parseTokenAmount("-5", "USDC", 6)).toThrow();
    expect(() => parseTokenAmount("0.0000001", "USDC", 6)).toThrow(/decimals/);
  });
});

it("explains token amounts, including inside batches, in units a person can judge", () => {
  const batch = encodeFunctionData({ abi, functionName: "multicall", args: [[transfer(DEMO.stranger, 40)]] });
  expect(describeTx(evaluate({ from, to: DEMO.usdc, data: batch }, policy).tx, policy)).toContain("(1) Transfer 40 USDC to 0x0b5d");
});

describe("attack fixtures", () => {
  it.each(ATTACKS.map((a) => [a.file, a] as const))("%s", (_f, a) => {
    expect(evaluate(a.tx, policy).decision).toBe(a.expect);
  });
});
