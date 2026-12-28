import { formatUnits, parseUnits, type Address } from "viem";
import type { DecodedTransaction } from "./types.js";

/** A spending limit in the token's own units ("500 USDC"), no price feed involved. */
export interface TokenLimit {
  address: Address;
  symbol: string;
  decimals: number;
  maxTransaction?: bigint;
  maxDailySpend?: bigint;
}

/** Token address (lowercase) -> raw amount. */
export type TokenAmounts = Record<string, bigint>;

export function parseTokenAmount(input: string | number, symbol: string, decimals: number): bigint {
  const m = /^\s*([0-9][0-9_,]*(?:\.[0-9]+)?)\s*([A-Za-z0-9.]+)?\s*$/.exec(String(input));
  if (!m) throw new Error(`Invalid ${symbol} amount "${input}". Use e.g. "500 ${symbol}".`);
  if (m[2] && m[2].toLowerCase() !== symbol.toLowerCase()) throw new Error(`Amount "${input}" is not in ${symbol}.`);
  const n = m[1]!.replace(/[_,]/g, "");
  if ((n.split(".")[1]?.length ?? 0) > decimals) throw new Error(`"${input}" has more than ${decimals} decimals.`);
  return parseUnits(n, decimals);
}

/** Integer part with separators; decimals trimmed to 6. */
export function fmtToken(raw: bigint, t: Pick<TokenLimit, "symbol" | "decimals">): string {
  const [i, d = ""] = formatUnits(raw, t.decimals).split(".");
  const frac = d.slice(0, 6).replace(/0+$/, "");
  return `${BigInt(i!).toLocaleString("en-US")}${frac ? "." + frac : ""} ${t.symbol}`;
}

const big = (x: unknown) => (typeof x === "bigint" ? x : 0n);
const same = (a?: unknown, b?: unknown) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

/** Tokens a single call takes out of the calling wallet, when the calldata says so. */
function outflow(c: DecodedTransaction): { token: string; amount: bigint } | undefined {
  const a = c.args;
  switch (c.functionName) {
    case "transfer":
      return { token: c.to, amount: big(a.amount) };
    case "transferFrom":
      // Pulling someone else's tokens isn't our spend. With no known sender, assume it is.
      return !c.from || same(a.from, c.from) ? { token: c.to, amount: big(a.amount) } : undefined;
    case "swapExactTokensForETH":
    case "swapExactTokensForTokens": {
      const token = (a.path as string[] | undefined)?.[0];
      return token ? { token, amount: big(a.amountIn) } : undefined;
    }
    case "exactInputSingle": {
      const p = a.params as { tokenIn: string; amountIn: bigint };
      // Counted even with ETH attached: 1 wei of value must not hide a token swap.
      return { token: p.tokenIn, amount: p.amountIn };
    }
    default:
      return undefined;
  }
}

/** Total tokens leaving across a transaction and every call batched inside it. */
export function tokenOutflows(calls: DecodedTransaction[]): TokenAmounts {
  const out: TokenAmounts = {};
  for (const c of calls) {
    const o = outflow(c);
    if (!o || o.amount === 0n) continue;
    const k = o.token.toLowerCase();
    out[k] = (out[k] ?? 0n) + o.amount;
  }
  return out;
}
