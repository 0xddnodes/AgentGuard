# Changelog

## 0.3.0: AgentGuard Server and persistent ledger

`max_daily_spend` used to hold only within a single `simulate` run, or with a hand-passed
`--spent`. An agent calling AgentGuard over a whole day started every check from zero.

### Added
- **`agentguard serve`**: a local HTTP authorization API. `POST /v1/authorize` evaluates
  and records; `POST /v1/inspect` dry-runs; `GET /v1/spend`, `/v1/ledger` and `/v1/policy`
  report state. Any agent, in any language, can call it before signing.
- **Persistent ledger** (`.agentguard/ledger.jsonl`): an append-only audit trail of every
  decision. Daily spend is a rolling 24h window per wallet, so it survives restarts and
  has no midnight reset.
- **`agentguard ledger`**: recent decisions plus 24h spend against the cap.
- **`agentguard inspect --ledger`**: the CLI shares the same ledger as the server.
- SDK: `authorize()`, `FileLedger`, `MemoryLedger`, `createAgentGuardServer()`.

### Security
- Authorizations are serialized per ledger: parallel requests can't jointly overspend
  the daily cap (covered by a test that fails without the lock).
- The server binds to `127.0.0.1` by default and refuses non-loopback hosts without a
  bearer token. Tokens are compared in constant time. Request bodies are capped at 256 KB.
- Smart-account spend is charged to the account, not the signing key.
- Corrupt ledger lines are skipped and reported instead of crashing.

20 new tests (54 total).

## 0.2.0: batch inspection

Batched transactions used to be checked as a single opaque call. An agent, or a prompt
injection steering it, could tuck a dangerous call inside an otherwise harmless batch.

### Security
- **Batches are unpacked.** `multicall(bytes[])`, `multicall(uint256,bytes[])` and ERC-4337
  smart-account `execute` / `executeBatch` calls are decoded recursively, and every rule
  runs against every inner call. Findings say which call triggered them (`In call #2: …`).
- **Spending limits count ETH sent by inner calls.** Value leaving through a smart account's
  `execute()` now counts against `max_transaction` and `max_daily_spend`.
- **Fail closed on deep nesting.** Batches nested more than 3 levels deep go to REVIEW
  (new rule: `batch-too-deep`).
- Calls a smart account makes are checked against the allowlist and blocklist, and swap
  output must come back to the account.

### Added
- `wallet.account` in the policy: your agent's ERC-4337 smart account. Calls into it are
  allowed, and everything it executes is checked call by call.
- Reports list every call in a batch with its target and status.
- Intent checks consider every action inside a batch.
- New fixture: `examples/attacks/smart-account-hidden-approval.json`.
- 18 new tests (34 total).

## 0.1.0: initial release
- `init`, `inspect`, `simulate`, `policy` and `demo` commands
- 11 deterministic policy rules, AI intent analysis with an offline fallback
