import { fmtEth, fmtTokenAmount } from "./amount.js";
import { flattenCalls, short } from "./engine.js";
import { labelFor, type Policy } from "./policy.js";
import type { AiAnalysis, DecodedTransaction, Verdict } from "./types.js";

/**
 * Intent analysis. Explains what a transaction actually does in plain English
 * and checks it against what the agent *said* it was doing.
 *
 * Two backends:
 *  - offline: deterministic heuristics, zero config, works in CI.
 *  - openai:  LLM analysis when OPENAI_API_KEY is set.
 */

export function describe(tx: DecodedTransaction, policy: Policy): string {
  const who = (a?: string) => {
    const l = labelFor(policy, a as `0x${string}`);
    return l ? `${l} (${short(a!)})` : short(a ?? "?");
  };
  switch (tx.category) {
    case "native-transfer":
      return `Send ${fmtEth(tx.value)} to ${who(tx.to)}.`;
    case "token-transfer":
      return `Transfer ${fmtTokenAmount(tx.args.amount as bigint)} base units of token ${who(tx.to)} to ${who(tx.recipient)}.`;
    case "approval": {
      const a = tx.approval;
      if (!a) return `Revoke operator approval on ${who(tx.to)}.`;
      if (a.allAssets) return `Give ${who(a.spender)} control over EVERY asset in collection ${who(a.token)}.`;
      return a.unlimited
        ? `Approve ${who(a.spender)} to spend an UNLIMITED amount of token ${who(a.token)}.`
        : `Approve ${who(a.spender)} to spend ${fmtTokenAmount(a.amount)} base units of token ${who(a.token)}.`;
    }
    case "swap":
      return `Swap via ${who(tx.to)}${tx.value > 0n ? ` using ${fmtEth(tx.value)}` : ""}, output to ${who(tx.recipient)}.`;
    case "wrap":
      return tx.functionName === "deposit" ? `Wrap ${fmtEth(tx.value)} on ${who(tx.to)}.` : `Unwrap tokens on ${who(tx.to)}.`;
    case "nft":
      return `Transfer NFT #${String(tx.args.tokenId)} from collection ${who(tx.to)} to ${who(tx.recipient)}.`;
    case "account-execute": {
      if (tx.batchTooDeep) return `Smart account ${who(tx.to)} executes a batch nested too deep to unpack.`;
      const parts = (tx.calls ?? []).map((c) => `${c.functionName ?? (c.category === "native-transfer" ? "send" : c.selector)} on ${who(c.to)}${c.value > 0n ? ` (${fmtEth(c.value)})` : ""}`);
      return `Smart account ${who(tx.to)} executes ${parts.length} call${parts.length === 1 ? "" : "s"}: ${parts.join("; ")}.`;
    }
    case "multicall": {
      const n = (tx.args.data as unknown[]).length;
      if (tx.batchTooDeep) return `Batch of ${n} calls on ${who(tx.to)}, nested too deep to unpack.`;
      const names = (tx.calls ?? []).map((c) => c.functionName ?? c.selector ?? "?").join(", ");
      return `Batch of ${n} call${n === 1 ? "" : "s"} on ${who(tx.to)}${tx.value > 0n ? ` using ${fmtEth(tx.value)}` : ""}: ${names}.`;
    }
    default:
      return `Call unknown function ${tx.selector} on ${who(tx.to)}${tx.value > 0n ? ` with ${fmtEth(tx.value)}` : ""}.`;
  }
}

const INTENT_HINTS: Record<string, string[]> = {
  swap: ["swap", "buy", "sell", "trade", "exchange", "convert"],
  approval: ["approve", "allowance", "permit", "enable", "authorize"],
  "token-transfer": ["send", "transfer", "pay", "tip"],
  "native-transfer": ["send", "transfer", "pay", "tip", "fund"],
  wrap: ["wrap", "unwrap", "weth"],
  nft: ["nft", "transfer", "send"],
};

export function offlineAnalysis(v: Verdict, policy: Policy): AiAnalysis {
  const tx = v.tx;
  const all = flattenCalls(tx);
  const risks: string[] = [];
  if (tx.calls && tx.calls.length > 1 && tx.calls.some((c) => c.approval || c.category === "unknown" || c.calls))
    risks.push("Sensitive calls are bundled inside a batch, where a quick glance at the outer call won't reveal them.");
  if (all.some((c) => c.approval?.unlimited))
    risks.push("Unlimited approvals are the #1 way agent wallets get drained — the spender can pull funds at any time, forever.");
  if (all.some((c) => c.category === "unknown")) risks.push("The agent is calling a function AgentGuard cannot decode; its effect is unknown.");
  if (all.some((c) => c.category === "swap" && c.recipient && c.from && c.recipient.toLowerCase() !== c.from.toLowerCase()))
    risks.push("Swap output is sent to a third-party address — a classic prompt-injection exfiltration pattern.");
  if (v.findings.some((f) => f.rule === "unknown-contract"))
    risks.push("First-time interaction with an unverified contract. Agents are easily steered to malicious contracts via injected instructions.");
  if (v.findings.some((f) => f.rule.startsWith("max-")))
    risks.push("The amount is larger than this wallet's configured risk budget.");

  let intentMatch: AiAnalysis["intentMatch"] = "not-provided";
  if (v.intent) {
    const text = v.intent.toLowerCase();
    // For batches, the intent should describe at least one of the actions inside.
    const actions = tx.calls ? flattenCalls(tx).filter((c) => !c.calls).map((c) => c.category) : [tx.category];
    const hints = actions.flatMap((c) => INTENT_HINTS[c] ?? []);
    if (!hints.length) intentMatch = "unclear";
    else intentMatch = hints.some((h) => text.includes(h)) ? "match" : "mismatch";
    // A stated swap that silently grants an approval is a mismatch worth surfacing.
    if (intentMatch === "mismatch")
      risks.unshift(`Agent said "${v.intent}" but the calldata is a ${tx.category.replace("-", " ")}.`);
  }

  return {
    provider: "offline",
    summary: describe(tx, policy),
    risks,
    intentMatch,
    escalate: intentMatch === "mismatch",
  };
}

function jsonSafe(x: unknown): unknown {
  return JSON.parse(JSON.stringify(x, (_k, val) => (typeof val === "bigint" ? val.toString() : val)));
}

export async function openAiAnalysis(v: Verdict, policy: Policy, opts: { apiKey: string; model: string }): Promise<AiAnalysis> {
  const payload = {
    transaction: jsonSafe({ ...v.tx, valueEth: fmtEth(v.tx.value) }),
    statedIntent: v.intent ?? null,
    plainDescription: describe(v.tx, policy),
    policyFindings: v.findings.map((f) => ({ rule: f.rule, title: f.title, detail: f.detail })),
    knownContracts: policy.allowedContracts.map((c) => ({ address: c.address, label: c.label })),
  };

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}` },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      model: opts.model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You are AgentGuard, a security analyst reviewing a blockchain transaction proposed by an autonomous AI agent. " +
            "You do NOT approve transactions — a deterministic policy engine does. Your job: explain in plain English what the " +
            "transaction does, list concrete risks, and judge whether it matches the agent's stated intent. Be concise. " +
            'Reply with JSON: {"summary": string (1-2 sentences), "risks": string[] (max 4, each one sentence), ' +
            '"intentMatch": "match"|"mismatch"|"unclear"|"not-provided", "escalate": boolean (true only if a human should review ' +
            "something the policy did not catch)}.",
        },
        { role: "user", content: JSON.stringify(payload) },
      ],
    }),
  });

  if (!res.ok) throw new Error(`OpenAI API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { choices: { message: { content: string } }[] };
  const parsed = JSON.parse(body.choices[0]?.message.content ?? "{}") as Partial<AiAnalysis>;
  return {
    provider: "openai",
    model: opts.model,
    summary: String(parsed.summary ?? describe(v.tx, policy)),
    risks: Array.isArray(parsed.risks) ? parsed.risks.map(String).slice(0, 4) : [],
    intentMatch: (["match", "mismatch", "unclear", "not-provided"] as const).includes(parsed.intentMatch as never)
      ? (parsed.intentMatch as AiAnalysis["intentMatch"])
      : "unclear",
    escalate: parsed.escalate === true,
  };
}

export async function analyze(v: Verdict, policy: Policy, opts: { offline?: boolean } = {}): Promise<AiAnalysis> {
  const apiKey = process.env.OPENAI_API_KEY;
  const useOpenAi = !opts.offline && policy.ai.enabled && policy.ai.provider === "openai" && !!apiKey;
  if (!useOpenAi) return offlineAnalysis(v, policy);
  const model = process.env.AGENTGUARD_MODEL || policy.ai.model || "gpt-4o-mini";
  try {
    return await openAiAnalysis(v, policy, { apiKey: apiKey!, model });
  } catch (err) {
    return { ...offlineAnalysis(v, policy), error: (err as Error).message };
  }
}
