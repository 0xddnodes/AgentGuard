# Changelog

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
