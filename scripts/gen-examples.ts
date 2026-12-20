// Regenerates examples/ from the demo scenarios so the docs never drift from the code.
import { mkdirSync, writeFileSync } from "node:fs";
import { ATTACKS, DEMO_POLICY_YAML, SCENARIOS } from "../src/demo/scenarios.js";

mkdirSync("examples/transactions", { recursive: true });
writeFileSync("examples/agentguard.yaml", DEMO_POLICY_YAML);
for (const s of SCENARIOS) {
  writeFileSync(`examples/transactions/${s.file}`, JSON.stringify(s.tx, null, 2) + "\n");
}
mkdirSync("examples/attacks", { recursive: true });
for (const s of ATTACKS) {
  writeFileSync(`examples/attacks/${s.file}`, JSON.stringify(s.tx, null, 2) + "\n");
}
console.log(`wrote ${ATTACKS.length} attack fixtures to examples/attacks/`);
console.log(`wrote ${SCENARIOS.length} transactions + policy to examples/`);
