import {
  decodeFunctionData,
  getAddress,
  isAddress,
  maxUint256,
  parseAbi,
  type Abi,
  type Address,
  type Hex,
  toFunctionSelector,
} from "viem";
import { parseTxValue } from "./amount.js";
import type { DecodedTransaction, ProposedTransaction, TxCategory } from "./types.js";

/**
 * Function signatures AgentGuard understands out of the box. Anything else is
 * flagged as opaque calldata — the agent is doing something we can't read.
 */
const KNOWN: { sig: string; category: TxCategory }[] = [
  // ERC-20
  { sig: "function transfer(address to, uint256 amount)", category: "token-transfer" },
  { sig: "function transferFrom(address from, address to, uint256 amount)", category: "token-transfer" },
  { sig: "function approve(address spender, uint256 amount)", category: "approval" },
  { sig: "function increaseAllowance(address spender, uint256 addedValue)", category: "approval" },
  // ERC-721 / ERC-1155
  { sig: "function setApprovalForAll(address operator, bool approved)", category: "approval" },
  { sig: "function safeTransferFrom(address from, address to, uint256 tokenId)", category: "nft" },
  // Permit2
  { sig: "function approve(address token, address spender, uint160 amount, uint48 expiration)", category: "approval" },
  // WETH-style wrappers
  { sig: "function deposit()", category: "wrap" },
  { sig: "function withdraw(uint256 amount)", category: "wrap" },
  // Uniswap V2-style routers
  { sig: "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline)", category: "swap" },
  { sig: "function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)", category: "swap" },
  { sig: "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)", category: "swap" },
  { sig: "function swapETHForExactTokens(uint256 amountOut, address[] path, address to, uint256 deadline)", category: "swap" },
  // Uniswap V3-style routers
  {
    sig: "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params)",
    category: "swap",
  },
  // Batching
  { sig: "function multicall(bytes[] data)", category: "multicall" },
];

const ENTRIES = KNOWN.map((k) => {
  const abi = parseAbi([k.sig]) as Abi;
  const fragment = abi[0] as unknown as { name: string; inputs: { name?: string }[] };
  return {
    ...k,
    abi,
    name: fragment.name,
    inputNames: fragment.inputs.map((i, idx) => i.name || `arg${idx}`),
    selector: toFunctionSelector(k.sig.replace(/^function\s+/, "")) as Hex,
  };
});

/** Anything at or above 2^128 is "unlimited" for all practical purposes. */
const UNLIMITED_THRESHOLD = 2n ** 128n;

export function normalizeAddress(a: string, field: string): Address {
  if (!isAddress(a, { strict: false })) throw new Error(`Invalid ${field} address: ${a}`);
  return getAddress(a);
}

export function knownSignatures(): string[] {
  return KNOWN.map((k) => k.sig.replace(/^function\s+/, ""));
}

export function decodeTransaction(tx: ProposedTransaction): DecodedTransaction {
  if (!tx || typeof tx !== "object") throw new Error("Transaction must be a JSON object.");
  if (!tx.to) throw new Error('Transaction is missing "to". (Contract deployments are not supported yet.)');

  const to = normalizeAddress(tx.to, "to");
  const from = tx.from ? normalizeAddress(tx.from, "from") : undefined;
  const value = parseTxValue(tx.value);
  const data = (tx.data ?? "0x") as Hex;

  const base = { to, from, value, chainId: tx.chainId, args: {} as Record<string, unknown> };

  if (data === "0x" || data.length <= 2) {
    return { ...base, category: "native-transfer", recipient: to, decoded: true };
  }

  if (!/^0x[0-9a-fA-F]*$/.test(data) || data.length < 10) {
    throw new Error("Transaction data must be 0x-prefixed hex with at least a 4-byte selector.");
  }

  const selector = data.slice(0, 10).toLowerCase() as Hex;
  const entry = ENTRIES.find((e) => e.selector === selector);
  if (!entry) {
    return { ...base, category: "unknown", selector, decoded: false };
  }

  let decodedArgs: readonly unknown[];
  try {
    decodedArgs = (decodeFunctionData({ abi: entry.abi, data }).args ?? []) as readonly unknown[];
  } catch {
    return { ...base, category: "unknown", selector, functionName: entry.name, decoded: false };
  }

  const args: Record<string, unknown> = {};
  entry.inputNames.forEach((n, i) => (args[n] = decodedArgs[i]));

  const out: DecodedTransaction = {
    ...base,
    args,
    category: entry.category,
    selector,
    functionName: entry.name,
    signature: entry.sig.replace(/^function\s+/, ""),
    decoded: true,
  };

  switch (entry.name) {
    case "approve": {
      if ("token" in args) {
        // Permit2: approve(token, spender, amount, expiration)
        const amount = args.amount as bigint;
        out.approval = {
          token: args.token as Address,
          spender: args.spender as Address,
          amount,
          unlimited: amount >= (2n ** 160n - 1n) || amount >= UNLIMITED_THRESHOLD,
          allAssets: false,
        };
      } else {
        const amount = args.amount as bigint;
        out.approval = {
          token: to,
          spender: args.spender as Address,
          amount,
          unlimited: amount === maxUint256 || amount >= UNLIMITED_THRESHOLD,
          allAssets: false,
        };
      }
      break;
    }
    case "increaseAllowance": {
      const amount = args.addedValue as bigint;
      out.approval = {
        token: to,
        spender: args.spender as Address,
        amount,
        unlimited: amount >= UNLIMITED_THRESHOLD,
        allAssets: false,
      };
      break;
    }
    case "setApprovalForAll": {
      const approved = args.approved as boolean;
      if (approved) {
        out.approval = {
          token: to,
          spender: args.operator as Address,
          amount: maxUint256,
          unlimited: true,
          allAssets: true,
        };
      }
      break;
    }
    case "transfer":
      out.recipient = args.to as Address;
      break;
    case "transferFrom":
    case "safeTransferFrom":
      out.recipient = args.to as Address;
      break;
    case "exactInputSingle": {
      const p = args.params as { recipient: Address };
      out.recipient = p.recipient;
      break;
    }
    default:
      if (entry.category === "swap") out.recipient = args.to as Address;
  }

  return out;
}
