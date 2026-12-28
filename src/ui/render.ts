import pc from "picocolors";
import { fmtEth } from "../core/amount.js";
import { short } from "../core/engine.js";
import { labelFor, type Policy } from "../core/policy.js";
import { fmtToken } from "../core/tokens.js";
import type { Decision, Finding, Verdict } from "../core/types.js";

const W = 66;
const ANSI = /\x1b\[[0-9;]*m/g;
const vis = (s: string) => s.replace(ANSI, "").length;
/** Text from the agent is untrusted: strip control characters so it can't redraw the operator's terminal. */
export const clean = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "");

const pad = (s: string, n: number) => s + " ".repeat(Math.max(0, n - vis(s)));

export const LOGO = [
  "    ___                    __  ______                     __",
  "   /   | ____ ____  ____  / /_/ ____/_  ______ __________/ /",
  "  / /| |/ __ `/ _ \\/ __ \\/ __/ / __/ / / / __ `/ ___/ __  / ",
  " / ___ / /_/ /  __/ / / / /_/ /_/ / /_/ / /_/ / /  / /_/ /  ",
  "/_/  |_\\__, /\\___/_/ /_/\\__/\\____/\\__,_/\\__,_/_/   \\__,_/   ",
  "      /____/                                                ",
];

export function banner(subtitle = "the security checkpoint between AI agents and the chain"): string {
  const grad = [pc.cyan, pc.cyan, pc.blue, pc.blue, pc.magenta, pc.magenta];
  return ["", ...LOGO.map((l, i) => grad[i]!(l)), pc.dim(`  ${subtitle}`), ""].join("\n");
}

export const decisionColor = (d: Decision) => (d === "APPROVE" ? pc.green : d === "REVIEW" ? pc.yellow : pc.red);
const decisionIcon = (d: Decision) => (d === "APPROVE" ? "✔" : d === "REVIEW" ? "◆" : "✖");

function header(title: string): string {
  const t = ` ${title} `;
  return pc.dim("╭─") + pc.bold(t) + pc.dim("─".repeat(Math.max(0, W - vis(t) - 3)) + "╮");
}
const footer = () => pc.dim("╰" + "─".repeat(W - 2) + "╯");
const section = (t: string) => "  " + pc.bold(pc.dim(t.toUpperCase()));
const kv = (k: string, v: string) => "  " + pc.dim(pad(k, 16)) + v;

function bar(ratio: number, width = 18, colorFor?: (r: number) => (s: string) => string): string {
  const r = Math.max(0, Math.min(1, ratio));
  const filled = Math.round(r * width);
  const color = colorFor ? colorFor(ratio) : ratio > 1 ? pc.red : ratio > 0.8 ? pc.yellow : pc.green;
  return color("█".repeat(filled)) + pc.dim("░".repeat(width - filled));
}

function wrap(text: string, width: number, indent: string): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (vis(cur + " " + w) > width && cur) {
      lines.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) lines.push(cur);
  return lines.map((l, i) => (i === 0 ? l : indent + l));
}

const sevColor: Record<Finding["severity"], (s: string) => string> = {
  critical: (s) => pc.red(pc.bold(s.toUpperCase())),
  high: pc.red,
  medium: pc.yellow,
  low: pc.cyan,
  info: pc.dim,
};

export function decisionBox(d: Decision): string {
  const text = `  ${decisionIcon(d)}  DECISION: ${d}  `;
  const c = decisionColor(d);
  return [
    c("  ╔" + "═".repeat(text.length) + "╗"),
    c("  ║") + pc.bold(c(text)) + c("║"),
    c("  ╚" + "═".repeat(text.length) + "╝"),
  ].join("\n");
}

export function renderVerdict(v: Verdict, policy: Policy, opts: { title?: string } = {}): string {
  const out: string[] = [];
  const tx = v.tx;
  out.push(header(opts.title ?? "TRANSACTION ANALYSIS"));
  out.push("");
  if (v.label) out.push("  " + pc.bold(clean(v.label)));
  if (v.intent) out.push("  " + pc.dim("agent intent  ") + pc.italic(`"${clean(v.intent)}"`));
  if (v.label || v.intent) out.push("");

  const target = labelFor(policy, tx.to);
  out.push(kv("Target", target ? `${pc.cyan(target)} ${pc.dim(short(tx.to))}` : pc.white(tx.to)));
  out.push(kv("Type", pc.white(tx.category)));
  if (tx.signature) out.push(kv("Function", pc.magenta(tx.signature.split("(")[0]!) + pc.dim("(…)")));
  else if (tx.selector) out.push(kv("Function", pc.red(`${tx.selector} (unknown)`)));
  out.push(kv("Amount", pc.bold(fmtEth(tx.value))));
  if (tx.approval) {
    const a = tx.approval;
    const sp = labelFor(policy, a.spender);
    out.push(kv("Spender", sp ? `${pc.cyan(sp)} ${pc.dim(short(a.spender))}` : pc.white(a.spender)));
    const limited = policy.tokenLimits.find((t) => t.address.toLowerCase() === a.token.toLowerCase());
    const amount = limited ? fmtToken(a.amount, limited) : a.amount.toLocaleString("en-US");
    out.push(kv("Allowance", a.unlimited ? pc.red(pc.bold(a.allAssets ? "ALL ASSETS" : "UNLIMITED (2^256-1)")) : amount));
  }
  if (tx.recipient && tx.category !== "native-transfer") out.push(kv("Recipient", short(tx.recipient)));
  if (tx.calls?.length) {
    // Worst effect per call id; a parent batch inherits its children's flags.
    const tagged = v.findings.map((f) => ({ id: /^In call #([\d.]+):/.exec(f.detail)?.[1], effect: f.effect })).filter((t) => t.id);
    const markFor = (id: string) => {
      const hits = tagged.filter((t) => t.id === id || t.id!.startsWith(id + "."));
      if (hits.some((t) => t.effect === "reject")) return pc.red("✖");
      if (hits.some((t) => t.effect === "review")) return pc.yellow("!");
      return pc.green("✔");
    };
    const lines: string[] = [];
    const walk = (calls: typeof tx.calls, prefix: string, indent: string) =>
      calls!.forEach((c, i) => {
        const id = prefix ? `${prefix}.${i + 1}` : `${i + 1}`;
        const name = c.functionName ?? `${c.selector ?? "?"} (unknown)`;
        const where = c.selfCall ? "" : pc.dim(` @ ${labelFor(policy, c.to) ?? short(c.to)}`);
        const extra = c.approval?.unlimited ? pc.red(" UNLIMITED") : c.recipient && c.category === "swap" ? pc.dim(` → ${short(c.recipient)}`) : "";
        const mark = markFor(id);
        lines.push(`${indent}${mark} ${pc.dim(`#${id}`)} ${pc.magenta(name)}${where}${extra}`);
        if (c.calls) walk(c.calls, id, indent + "  ");
      });
    walk(tx.calls, "", "");
    out.push(kv("Batch", `${tx.calls.length} call${tx.calls.length === 1 ? "" : "s"}`));
    for (const l of lines) out.push("  " + " ".repeat(16) + l);
  }

  const tokenRows = policy.tokenLimits.flatMap((t) => {
    const n = v.tokenSpend[t.address.toLowerCase()];
    return n ? [kv(`${t.symbol} spent`, pc.bold(fmtToken(n, t)) + (t.maxTransaction !== undefined ? pc.dim(` / ${fmtToken(t.maxTransaction, t)} per tx`) : ""))] : [];
  });
  out.push(...tokenRows);

  if (tx.value > 0n && (v.limits.maxTransaction !== undefined || v.limits.maxDailySpend !== undefined)) {
    out.push("");
    out.push(section("Limits"));
    if (v.limits.maxTransaction !== undefined) {
      const r = Number(tx.value) / Number(v.limits.maxTransaction);
      out.push(
        "  " +
          pad(pc.dim("Per-transaction"), 18) +
          pad(`${fmtEth(tx.value)} / ${fmtEth(v.limits.maxTransaction)}`, 24) +
          bar(r) +
          " " +
          (r > 1 ? pc.red("✖") : pc.green("✔")),
      );
    }
    if (v.limits.maxDailySpend !== undefined) {
      const r = Number(v.limits.spentAfter) / Number(v.limits.maxDailySpend);
      out.push(
        "  " +
          pad(pc.dim("Daily spend"), 18) +
          pad(`${fmtEth(v.limits.spentAfter)} / ${fmtEth(v.limits.maxDailySpend)}`, 24) +
          bar(r) +
          " " +
          (r > 1 ? pc.red("✖") : pc.green("✔")),
      );
    }
  }

  if (v.analysis) {
    const a = v.analysis;
    out.push("");
    out.push(section(`AI analysis · ${a.provider === "openai" ? a.model : "offline engine"}`));
    out.push("  " + pc.cyan("›") + " " + wrap(clean(a.summary), W - 6, "    ").join("\n"));
    for (const r of a.risks) out.push("  " + pc.yellow("!") + " " + wrap(clean(r), W - 6, "    ").join("\n"));
    if (a.intentMatch !== "not-provided") {
      const c = a.intentMatch === "match" ? pc.green : a.intentMatch === "mismatch" ? pc.red : pc.yellow;
      out.push("  " + pc.dim("intent check  ") + c(a.intentMatch.toUpperCase()));
    }
    if (a.error) out.push("  " + pc.dim(`(LLM unavailable, used offline engine: ${a.error.slice(0, 60)})`));
  }

  out.push("");
  if (v.findings.length === 0) {
    out.push(section("Policy checks"));
    out.push("  " + pc.green("✔ All policy checks passed"));
  } else {
    out.push(section("Policy violations"));
    for (const f of v.findings) {
      const tag = f.effect === "reject" ? pc.red("[✖]") : f.effect === "review" ? pc.yellow("[!]") : pc.dim("[i]");
      out.push(`  ${tag} ${pc.bold(f.title)} ${sevColor[f.severity](`· ${f.severity}`)}${f.source === "ai" ? pc.magenta(" ai") : ""}`);
      out.push("      " + pc.dim(wrap(f.detail, W - 8, "      ").join("\n")));
    }
  }

  out.push("");
  const riskColor = (r: number) => (r >= 0.6 ? pc.red : r >= 0.25 ? pc.yellow : pc.green);
  const rc = riskColor(v.riskScore / 100);
  out.push("  " + pad(pc.dim("Risk score"), 18) + bar(v.riskScore / 100, 24, riskColor) + " " + rc(pc.bold(`${v.riskScore}/100`)));
  out.push("");
  out.push(decisionBox(v.decision));
  out.push("");
  out.push(footer());
  return out.join("\n");
}

/** Plain-JSON view of a verdict (bigints as decimal strings). */
export function verdictToObject(v: Verdict): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify(
      {
        decision: v.decision,
        riskScore: v.riskScore,
        label: v.label,
        intent: v.intent,
        tx: v.tx,
        limits: v.limits,
        tokenSpend: v.tokenSpend,
        findings: v.findings,
        analysis: v.analysis,
      },
      (_k, val) => (typeof val === "bigint" ? val.toString() : val),
    ),
  );
}

export function toJson(v: Verdict): string {
  return JSON.stringify(verdictToObject(v), null, 2);
}

export const EXIT_CODES: Record<Decision, number> = { APPROVE: 0, REVIEW: 2, REJECT: 3 };
