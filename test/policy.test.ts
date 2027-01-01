import { describe, expect, it } from "vitest";
import { DEFAULT_ANSWERS, renderPolicy } from "../src/commands/init.js";
import { compilePolicy, parsePolicyYaml } from "../src/core/policy.js";
import { DEMO, DEMO_POLICY_YAML } from "../src/demo/scenarios.js";

describe("policy files", () => {
  it("rejects a misspelled limit instead of silently dropping it", () => {
    const typo = DEMO_POLICY_YAML.replace("  max_transaction:", "  max_transacton:");
    expect(typo).not.toBe(DEMO_POLICY_YAML);
    expect(() => parsePolicyYaml(typo)).toThrow(/wallet: .*max_transacton/);
  });

  it("rejects unknown keys at every level", () => {
    const token = { address: DEMO.usdc, symbol: "USDC", decimals: 6, max_daily: "5 USDC" };
    expect(() => compilePolicy({ permission: {} })).toThrow(/permission/);
    expect(() => compilePolicy({ network: { chainid: 1 } })).toThrow(/chainid/);
    expect(() => compilePolicy({ permissions: { block_contracts: [] } })).toThrow(/block_contracts/);
    expect(() => compilePolicy({ wallet: { token_limits: [token] } })).toThrow(/max_daily/);
    expect(() => compilePolicy({ ai: { can_esclate: true } })).toThrow(/can_esclate/);
    expect(() => compilePolicy({ permissions: { allowed_contracts: [{ address: DEMO.usdc, lable: "USDC" }] } })).toThrow(/allowed_contracts/);
  });

  it("still loads the demo policy, what `init` writes, and an empty one", () => {
    expect(() => parsePolicyYaml(DEMO_POLICY_YAML)).not.toThrow();
    expect(() => parsePolicyYaml(renderPolicy(DEFAULT_ANSWERS))).not.toThrow();
    expect(() => compilePolicy({})).not.toThrow();
  });
});
