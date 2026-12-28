import { formatEther, parseEther } from "viem";

const UNIT_RE = /^\s*([0-9]*\.?[0-9]+)\s*(eth|ether|gwei|wei)?\s*$/i;

/**
 * Parse a policy amount. Bare numbers are treated as ETH ("0.05" === "0.05 ETH").
 */
export function parsePolicyAmount(input: string | number): bigint {
  if (typeof input === "number") return parseEther(input.toString());
  const m = UNIT_RE.exec(input);
  if (!m) throw new Error(`Invalid amount "${input}". Use e.g. "0.05 ETH".`);
  return toWei(m[1]!, (m[2] ?? "eth").toLowerCase());
}

/**
 * Parse a transaction value. Bare integers / hex are wei (what an agent's wallet
 * library emits); "0.15 ETH" style strings are also accepted for readability.
 */
export function parseTxValue(input: string | number | undefined): bigint {
  if (input === undefined || input === null || input === "") return 0n;
  if (typeof input === "number") {
    // JSON numbers are wei. A fraction means someone meant ETH; a negative would hand budget back.
    if (!Number.isSafeInteger(input) || input < 0)
      throw new Error(`Invalid transaction value ${input}. Numbers must be whole, non-negative wei; use a string for large or ETH amounts.`);
    return BigInt(input);
  }
  if (typeof input !== "string") throw new Error("Transaction value must be a string or a number.");
  const s = input.trim();
  if (/^0x[0-9a-f]+$/i.test(s)) return BigInt(s);
  if (/^[0-9]+$/.test(s)) return BigInt(s);
  const m = UNIT_RE.exec(s);
  if (!m) throw new Error(`Invalid transaction value "${input}".`);
  return toWei(m[1]!, (m[2] ?? "eth").toLowerCase());
}

function toWei(n: string, unit: string): bigint {
  switch (unit) {
    case "wei":
      if (n.includes(".")) throw new Error(`Wei amounts must be integers: ${n}`);
      return BigInt(n);
    case "gwei":
      return parseEther(n) / 1_000_000_000n;
    default:
      return parseEther(n);
  }
}

/** 0.150000 -> "0.15 ETH" */
export function fmtEth(wei: bigint): string {
  const s = formatEther(wei);
  const [i, d = ""] = s.split(".");
  const trimmed = d.slice(0, 6).replace(/0+$/, "");
  return `${i}${trimmed ? "." + trimmed : ""} ETH`;
}

export function fmtTokenAmount(raw: bigint): string {
  return raw.toLocaleString("en-US");
}
