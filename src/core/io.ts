import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { ProposedTransaction } from "./types.js";

export interface LoadedTx {
  source: string;
  tx: ProposedTransaction;
}

function parseFile(path: string): LoadedTx[] {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`Could not parse ${path}: ${(e as Error).message}`);
  }
  const list = Array.isArray(json) ? json : [json];
  return list.map((tx, i) => ({
    source: list.length > 1 ? `${basename(path)}#${i + 1}` : basename(path),
    tx: tx as ProposedTransaction,
  }));
}

/** Accepts files, JSON arrays, or directories of *.json files (sorted by name). */
export function loadTransactions(paths: string[]): LoadedTx[] {
  return paths.flatMap((p) => {
    const full = resolve(p);
    if (!existsSync(full)) throw new Error(`File not found: ${p}`);
    if (statSync(full).isDirectory()) {
      return readdirSync(full)
        .filter((f) => f.endsWith(".json"))
        .sort()
        .flatMap((f) => parseFile(join(full, f)));
    }
    return parseFile(full);
  });
}

export async function readStdin(): Promise<LoadedTx[]> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  let json: unknown;
  try {
    json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (e) {
    throw new Error(`Could not parse stdin: ${(e as Error).message}`);
  }
  const list = Array.isArray(json) ? json : [json];
  return list.map((tx, i) => ({ source: `stdin#${i + 1}`, tx: tx as ProposedTransaction }));
}
