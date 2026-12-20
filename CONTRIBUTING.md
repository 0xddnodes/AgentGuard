# Contributing to AgentGuard

Thanks for helping make autonomous agents safer onchain.

## Setup

```bash
npm install
npm test
npm run demo
```

## Good first contributions

- **New decoders**: add a function signature to `KNOWN` in `src/core/decoder.ts`.
- **New rules**: add an entry to `RULES` in `src/core/engine.ts` with a test in `test/`.
- **Policy templates**: share a policy for a real agent use case in `examples/`.
- **Attack scenarios**: a transaction AgentGuard *should* catch but doesn't. Open an issue with the JSON.

## Principles

1. **The policy engine decides.** Rules are deterministic, synchronous and testable.
2. **AI can only escalate.** No code path may let model output turn a REVIEW or REJECT into an APPROVE.
3. **Fail closed.** If AgentGuard can't understand a transaction, it asks a human.

Run `npm run typecheck && npm test` before opening a PR.
