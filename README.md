<div align="center">

```
    ___                    __  ______                     __
   /   | ____ ____  ____  / /_/ ____/_  ______ __________/ /
  / /| |/ __ `/ _ \/ __ \/ __/ / __/ / / / __ `/ ___/ __  /
 / ___ / /_/ /  __/ / / / /_/ /_/ / /_/ / /_/ / /  / /_/ /
/_/  |_\__, /\___/_/ /_/\__/\____/\__,_/\__,_/_/   \__,_/
      /____/
```

### An AI agent shouldn't have unrestricted access to your wallet.

**AgentGuard is the security checkpoint between autonomous AI agents and the blockchain.**<br/>
It reads every transaction your agent proposes, explains it in plain English, and enforces<br/>
*your* rules before anything gets signed.

<br/>

![status](https://img.shields.io/badge/status-MVP-8A2BE2?style=for-the-badge)
![built for](https://img.shields.io/badge/built%20for-Robinhood%20Chain-00C805?style=for-the-badge)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![license](https://img.shields.io/badge/license-MIT-black?style=for-the-badge)
[![CI](https://img.shields.io/github/actions/workflow/status/0xddnodes/AgentGuard/ci.yml?branch=main&style=for-the-badge&label=CI)](https://github.com/0xddnodes/AgentGuard/actions)
[![stars](https://img.shields.io/github/stars/0xddnodes/AgentGuard?style=for-the-badge&color=yellow)](https://github.com/0xddnodes/AgentGuard/stargazers)

[**Quickstart**](#-quickstart) · [**How it works**](#-how-it-works) · [**Policy reference**](#-policy-reference) · [**Roadmap**](#-roadmap) · [**Vision**](#-the-vision)

</div>

---

## ⚡ The 10-second pitch

Agents are about to move real money. They'll swap, lend, provide liquidity, and claim rewards, on their own, around the clock.

And they **will** make mistakes:

| What goes wrong | How it happens | AgentGuard |
|---|---|:---:|
| 🩸 **Unlimited approval** | Agent approves `2^256-1` of your USDC to a contract that later drains it | ✖ `REJECT` |
| 🎣 **Malicious contract** | A prompt-injected web page tells the agent to "claim an airdrop" | ◆ `REVIEW` |
| 🔀 **Redirected funds** | Swap calldata quietly sends the output to an attacker's address | ✖ `REJECT` |
| 💸 **Overspending** | A bug or a bad loop sends 10x what you meant to spend | ✖ `REJECT` |
| 📦 **Smuggled calls** | A harmless-looking batch hides an approval as its second call | ✖ `REJECT` |
| 🪙 **Token drain** | 25,000 USDC goes to a stranger in a transaction worth "0 ETH" | ✖ `REJECT` |
| 🕳️ **Opaque calls** | The agent calls a function nobody can decode | ◆ `REVIEW` |

AgentGuard sits in front of the signer and gives every proposed transaction one of three verdicts: **APPROVE**, **REVIEW** (a human signs off) or **REJECT**.

> [!IMPORTANT]
> **The AI explains. The policy decides.**
> The LLM never gets the final say. A deterministic, auditable policy engine makes every decision. AI analysis can **escalate** a transaction to human review, but it can **never approve** one. That's the line between a security tool and a liability.

---

## 🎬 See it

```bash
git clone https://github.com/0xddnodes/AgentGuard && cd AgentGuard
npm install
npm run demo
```

<p align="center"><img src="docs/demo.gif" alt="AgentGuard demo" width="820"></p>

The demo plays a portfolio agent proposing five transactions against a real policy. Here's one:

```
╭─ TRANSACTION ANALYSIS · 03-unlimited-approval.json ────────────╮

  Approve USDC spending
  agent intent  "Approve the router so I can swap USDC"

  Target          USDC 0xE7cE…B196
  Type            approval
  Function        approve(…)
  Spender         Known Drainer 0xd968…2386
  Allowance       UNLIMITED (2^256-1)

  AI ANALYSIS · OFFLINE ENGINE
  › Approve Known Drainer (0xd968…2386) to spend an UNLIMITED
    amount of token USDC (0xE7cE…B196).
  ! Unlimited approvals are the #1 way agent wallets get drained
    — the spender can pull funds at any time, forever.

  POLICY VIOLATIONS
  [✖] Unlimited token approval  critical
      The agent is granting Known Drainer (0xd968…2386)
      unlimited spending of token USDC (0xE7cE…B196).
  [✖] Approval to blocked spender  critical
      Known Drainer (0xd968…2386) is on the blocklist.

  Risk score        ██████████████████████░░ 90/100

  ╔═══════════════════════╗
  ║  ✖  DECISION: REJECT  ║
  ╚═══════════════════════╝
╰────────────────────────────────────────────────────────────────╯
```

Then replay a whole agent session with stateful spending limits:

```
$ agentguard simulate examples/transactions -p examples/agentguard.yaml

  SIMULATION TIMELINE  · robinhood-chain-testnet · policy-only
  ──────────────────────────────────────────────────────────────────────────────
  #  transaction                       value        spent today    decision
  1  Swap 0.02 ETH → USDC              0.02 ETH     0.02 ETH       APPROVE
  2  Claim 'airdrop' from unverified   0.01 ETH     0.02 ETH       REVIEW   Unknown contract — human approval required
  3  Approve USDC spending             0 ETH        0.02 ETH       REJECT   Unlimited token approval
  4  Send 0.15 ETH                     0.15 ETH     0.02 ETH       REJECT   Transaction exceeds spending limit
  5  Swap 0.03 ETH → USDC (recipient   0.03 ETH     0.02 ETH       REJECT   Funds routed to blocked address
  ──────────────────────────────────────────────────────────────────────────────
  1 approved  1 need review  3 rejected   agent spend: 0.02 ETH / 0.2 ETH
```

---

## 🚀 Quickstart

**Requirements:** Node.js 20+

```bash
git clone https://github.com/0xddnodes/AgentGuard && cd AgentGuard
npm install && npm run build && npm link   # puts `agentguard` on your PATH
```

**1. Create a policy** (interactive, takes about 30 seconds):

```bash
agentguard init
```

**2. Inspect a transaction your agent wants to send:**

```bash
agentguard inspect tx.json
```

**3. Replay an entire agent session:**

```bash
agentguard simulate ./session/
```

**4. Put it in front of your agent** with the authorization server:

```bash
agentguard serve          # → http://127.0.0.1:8787
```

**5. Optional: turn on LLM-powered intent analysis.** Without a key, AgentGuard uses its built-in offline analyzer, so it works fully offline and in CI.

```bash
export OPENAI_API_KEY=sk-...
```

---

## 🧠 How it works

```mermaid
flowchart LR
    A["🤖 Autonomous AI agent"] -->|proposes tx| G

    subgraph G["🛡️ AgentGuard"]
        direction TB
        D["Decoder<br/><sub>viem · calldata → intent</sub>"] --> P["Policy engine<br/><sub>deterministic · has final say</sub>"]
        D --> AI["AI analysis<br/><sub>explains · can only escalate</sub>"]
        AI -.->|escalate| P
    end

    P -->|APPROVE| C["⛓️ Robinhood Chain"]
    P -->|REVIEW| H["👤 Human approval"]
    P -->|REJECT| X["✖ Blocked"]
    H -->|signs off| C
```

1. **Decode.** Raw calldata becomes a typed action using [viem](https://viem.sh): ERC-20 transfers and approvals, Permit2, `setApprovalForAll`, Uniswap V2/V3-style swaps, WETH wraps and more. **Batches are unpacked**: `multicall` and ERC-4337 smart-account `execute`/`executeBatch` calls are decoded recursively, so nothing hides inside a bundle. Anything it can't decode is flagged as **opaque**.
2. **Enforce.** Sixteen deterministic rules check every call against your `agentguard.yaml`: ETH and token spending caps, daily budgets, known recipients, contract allowlists and blocklists, approval limits, recipient integrity, chain lock.
3. **Explain.** An LLM (or the offline engine) turns the action into plain English, lists concrete risks, and checks whether the calldata matches what the agent *said* it was doing.
4. **Decide.** `REJECT` beats `REVIEW` beats `APPROVE`. The result is a human-readable report, a JSON verdict, and an exit code your agent can branch on.

---

## 🧰 Commands

| Command | What it does |
|---|---|
| `agentguard init` | Interactive wizard that writes `agentguard.yaml`. `--yes` for safe defaults. |
| `agentguard inspect <tx.json…>` | Full security report for one or more transactions. Reads stdin with `-`. |
| `agentguard simulate <files/dir>` | Replays a sequence with **stateful daily spend**. `--rpc <url>` adds an onchain `eth_call` dry-run. |
| `agentguard serve` | **Authorization API.** Agents in any language `POST` a transaction before signing. Spend persists across calls. |
| `agentguard approvals` | Transactions waiting for a human. Decide with `approve <id>` or `deny <id>`. |
| `agentguard ledger` | Audit trail of every decision, plus rolling 24h spend per wallet. |
| `agentguard policy` | Validates a policy and prints what it enforces. |
| `agentguard demo` | Five-scenario walkthrough. No setup needed. |

<details>
<summary><b>All flags</b></summary>

```
inspect   -p, --policy <file>   policy file (default: agentguard.yaml)
          --json                machine-readable verdict
          --offline             never call an LLM
          --spent <amount>      amount already spent today, e.g. "0.1 ETH"

simulate  -p, --policy <file>
          --rpc <url>           dry-run each tx via eth_call (or AGENTGUARD_RPC_URL)
          --spent <amount>      starting spend for today
          --json | --offline
          -V, --verbose         full report for every step

init      -y, --yes             write defaults without prompting
          -f, --force           overwrite an existing policy
          -o, --output <file>

serve     --port, --host, --ledger <file>, --token <token>
          --operator-token <t>  token for approving REVIEWs (generated if unset)
          --approval-ttl <min>  how long a request waits (default: 15)
          --notify <url>        POST JSON to a webhook when a human is needed
          --no-approvals        REVIEW is final

approvals | approve <id> | deny <id>
          --url <url>           server (or AGENTGUARD_URL)
          --token <token>       operator token (or AGENTGUARD_OPERATOR_TOKEN)
          --note <text>         recorded in the ledger (approve, deny)

demo      --fast                no pauses (CI / screenshots)
          --offline
```

</details>

### 🔌 AgentGuard Server: one HTTP call before every signature

```bash
agentguard serve --policy agentguard.yaml
```

Your agent posts the transaction it wants to send. AgentGuard answers with a verdict, records it, and keeps the daily budget across every call, every process and every restart.

```bash
curl -s localhost:8787/v1/authorize -d @tx.json
# → { "decision": "REJECT", "riskScore": 90, "findings": [...], "ledgerEntryId": "cfc17296-…" }
```

```python
# Python agent: no SDK needed
verdict = requests.post("http://127.0.0.1:8787/v1/authorize", json=tx).json()
if verdict["decision"] != "APPROVE":
    raise Blocked(verdict["findings"][0]["title"])
```

| Endpoint | |
|---|---|
| `POST /v1/authorize` | Evaluate and **record**. Approved value counts toward the daily cap. |
| `POST /v1/inspect` | Dry run. Same verdict, nothing recorded. |
| `GET /v1/spend?wallet=0x…` | Approved ETH and token spend in the last 24h vs. the caps. |
| `GET /v1/ledger?limit=50` | Audit trail of recent decisions. |
| `GET /v1/policy` | What the loaded policy enforces. |
| `GET /v1/approvals/:id?wait=30` | Outcome of a REVIEW. Waits up to 60s for a human. |
| `GET /v1/approvals` | *Operator only.* Requests, `?status=pending`. |
| `POST /v1/approvals/:id/approve` · `/deny` | *Operator only.* Decide, with an optional `{"note"}`. |

**Safe by default.** It binds to `127.0.0.1` and refuses to listen on a network interface without a bearer token (`AGENTGUARD_TOKEN`). Requests from web pages are refused, so a site you visit can't talk to it. Authorizations are serialized, so parallel requests can't jointly overspend the cap.

**The ledger** (`.agentguard/ledger.jsonl`) is an append-only record of every APPROVE / REVIEW / REJECT. The daily cap is a **rolling 24-hour window**, so there's no midnight reset to exploit. Smart-account spend is charged to the account, not the signing key. The CLI can use the same ledger: `agentguard inspect tx.json --ledger`.

### 👤 Human approvals: REVIEW is a question, not a dead end

When a verdict is `REVIEW`, the server queues the transaction and the agent gets an approval id. You decide from another terminal:

```
$ agentguard approvals

  1 WAITING FOR A HUMAN

  ◆ 19728f04  Transfer 40 USDC to 0x0b5d…B8c9.
    to         0xE7cEc8dB6d5ef047f2aA619d3AbBd6468AabB196 transfer(…)
    recipient  0x0b5d6b3f0c4e6d5bc9a2E1F8A3C7D4e5f6a7B8c9
    value      0 ETH
    agent says "Send 40 USDC to the data provider for this month"
    why        Payment to unknown recipient. 0x0b5d…B8c9 is not on the allowlist.
    risk       35/100  · expires in 15 min

$ agentguard approve 19728f04 --note "known vendor"
```

```python
# The agent waits for your answer
if verdict["approval"]:
    url = f"http://127.0.0.1:8787/v1/approvals/{verdict['approval']['id']}?wait=60"
    while (answer := requests.get(url).json())["status"] == "pending":
        pass
    if answer["status"] != "approved":
        raise Blocked(answer["status"])      # denied or expired
```

- **The agent can't approve itself.** Deciding needs a separate operator token, printed when the server starts. Keep it out of your agent's environment and out of any log or directory the agent can read.
- **You can approve a REVIEW, never a REJECT.** Every hard limit is checked again when you approve, against what has been spent *by then*.
- **One approval, one exact transaction.** It covers the transaction behind the `digest`, once. Sign what you submitted, unchanged.
- **Silence is a no.** Requests expire after 15 minutes, and a server restart drops them.

`--notify <url>` posts a JSON message to a webhook when a human is needed.

### Exit codes: built to be wired into agents

| Code | Verdict |
|:---:|---|
| `0` | ✔ **APPROVE**: safe to sign |
| `2` | ◆ **REVIEW**: route to a human |
| `3` | ✖ **REJECT**: do not sign |
| `1` | error |

```bash
agentguard inspect tx.json --json > verdict.json && sign_and_send tx.json
```

---

## 📜 Policy reference

Unknown keys are an error, so a misspelled limit can't silently turn itself off.

```yaml
version: 1

network:
  name: robinhood-chain-testnet
  # chain_id: 0                       # lock the policy to one chain

wallet:
  max_transaction: 0.05 ETH           # hard cap per transaction
  max_daily_spend: 0.2 ETH            # cumulative cap per day
  # account: "0xYourSmartAccount"     # ERC-4337 account: batches are checked call by call
  # address: "0xYourAgentWallet"      # reject transactions from any other wallet
  token_limits:                       # in the token's own units, no price feed
    - address: "0xUSDC..."
      symbol: USDC
      decimals: 6
      max_transaction: 500 USDC       # also caps approvals
      max_daily_spend: 1000 USDC

permissions:
  allowed_contracts:
    - address: "0xApprovedRouter..."
      label: DEX Router               # labels show up in reports
    - "0xApprovedToken..."
  blocked_contracts:
    - address: "0xKnownDrainer..."
      label: Known Drainer
  allowed_recipients:                 # wallets the agent may pay without asking
    - address: "0xDataProvider..."
      label: Data provider
  require_human_for_unknown_recipients: true  # false = pay anyone, within limits
  allow_unlimited_approvals: false
  require_human_for_unknown_contracts: true   # false = hard reject instead
  blocked_functions: [setApprovalForAll]
  allow_opaque_calldata: false        # undecodable calls -> REVIEW
  enforce_self_recipient: true        # swap output must return to the agent

ai:
  enabled: true                       # uses OPENAI_API_KEY when present
  provider: openai                    # or: offline
  model: gpt-4o-mini
  can_escalate: true                  # AI may raise APPROVE -> REVIEW. Never the reverse.
```

<details>
<summary><b>Rules: 16 deterministic + AI escalation</b></summary>

| Rule | Triggers when | Effect |
|---|---|---|
| `chain-mismatch` | tx `chainId` ≠ policy `chain_id` | REJECT |
| `blocked-contract` | target is on the blocklist | REJECT |
| `blocked-recipient` | swap/transfer output lands on a blocklisted address | REJECT |
| `max-transaction` | value > `max_transaction` | REJECT |
| `max-daily-spend` | spent today + value > `max_daily_spend` | REJECT |
| `unknown-contract` | target not allowlisted | REVIEW / REJECT |
| `unlimited-approval` | allowance ≥ 2¹²⁸ or `setApprovalForAll(true)` | REJECT |
| `approval-spender` | spender not allowlisted | REVIEW / REJECT |
| `blocked-function` | function name in `blocked_functions` | REJECT |
| `opaque-calldata` | selector can't be decoded | REVIEW |
| `batch-too-deep` | batches nested deeper than 3 levels | REVIEW |
| `recipient-redirect` | swap output ≠ agent wallet | REJECT |
| `unknown-recipient` | ETH, token or NFT payment to an address that isn't allowlisted | REVIEW |
| `token-limit` | tokens sent, sold or approved go over that token's limit | REJECT |
| `missing-sender` | spends or swaps without a `from`, so budgets can't be checked | REVIEW |
| `wrong-sender` | `from` isn't the wallet in `wallet.address` | REJECT |
| `ai-escalation` | LLM flags an intent mismatch or risk the rules missed | REVIEW |

</details>

<details>
<summary><b>Transaction format</b></summary>

This is the same shape a wallet library (viem, ethers, an ERC-4337 bundler) would hand a signer, plus optional agent context:

```json
{
  "from": "0x15EE777Fda37B88C7ed351B7C9AcbAC64F2Ff86D",
  "to": "0x983F83bE35970E7e6BDD6C93e6B6d115749F258A",
  "value": "20000000000000000",
  "data": "0x7ff36ab5…",
  "label": "Swap 0.02 ETH → USDC",
  "agent": {
    "id": "portfolio-agent-01",
    "intent": "Swap 0.02 ETH for USDC to rebalance the portfolio"
  }
}
```

`value` accepts wei (decimal or hex) or human units: `"0.15 ETH"`, `"20 gwei"`. Files can hold a single object or an array, and `simulate` accepts whole directories.

</details>

<details>
<summary><b>Use it as a library (SDK preview)</b></summary>

```ts
import { authorize, FileLedger, loadPolicy } from "agentguard";

const policy = loadPolicy("agentguard.yaml");
const ledger = new FileLedger();          // persistent spend + audit trail

async function safeSend(tx) {
  const { verdict } = await authorize(tx, policy, ledger);
  if (verdict.decision === "REJECT") throw new Error(verdict.findings[0].title);
  if (verdict.decision === "REVIEW") return requestHumanApproval(tx, verdict);
  return wallet.sendTransaction(tx);
}
```

</details>

---

## 🗺️ Roadmap

AgentGuard ships in public. ✅ = live in this repo.

### Phase 1: AgentGuard CLI `← we are here`

- [x] Transaction decoding with viem (ERC-20, Permit2, NFT approvals, V2/V3 swaps, WETH)
- [x] Batch inspection: `multicall` and ERC-4337 `execute`/`executeBatch`, decoded recursively
- [x] Spending limits count ETH sent by every call inside a batch
- [x] YAML policy engine with 16 deterministic rules
- [x] Per-transaction and daily spending limits
- [x] Contract allowlists and blocklists with human-readable labels
- [x] Unlimited-approval and `setApprovalForAll` detection
- [x] Swap-recipient tampering detection (prompt-injection exfiltration)
- [x] AI intent analysis (OpenAI) with automatic offline fallback
- [x] "AI can only escalate" safety model
- [x] Interactive `agentguard init` wizard
- [x] `inspect`, `simulate`, `policy` and `demo` commands
- [x] Stateful multi-transaction simulation
- [x] Onchain dry-run via `eth_call` (`--rpc`)
- [x] JSON output and exit codes for agent and CI integration
- [x] Persistent spend ledger: rolling 24h window, append-only audit trail
- [x] `agentguard serve`: local authorization API for agents in any language
- [x] Race-safe authorizations (parallel requests can't overspend)
- [x] Human approvals: `REVIEW` waits for a person, with a separate operator token
- [x] Token limits in the token's own units (`500 USDC` per transaction, `1000 USDC` a day)
- [x] Known-recipient checks for ETH, token and NFT payments
- [ ] Full ERC-4337 `UserOperation` / `handleOps` decoding
- [ ] One budget across all tokens, using price feeds
- [ ] Contract verification and reputation lookups
- [ ] Anthropic, local and open-weight model providers
- [ ] `npx agentguard` on npm

### Phase 2: AgentGuard SDK

- [ ] `npm i @agentguard/sdk`: wrap any viem or ethers wallet in one line
- [ ] Drop-in middleware for popular agent frameworks
- [ ] Approve from Telegram, Slack and push
- [ ] Policy-as-code test harness for agent developers

### Phase 3: AgentGuard Smart Wallet

- [ ] ERC-4337 smart account with policy enforced **onchain**
- [ ] Scoped session keys per agent (spend caps, contract scopes, expiry)
- [ ] Onchain human-approval module for `REVIEW` decisions
- [ ] Native Robinhood Chain deployment

### Phase 4: AgentGuard Network

- [ ] Shared, real-time threat intelligence across every protected agent
- [ ] Hosted authorization API for apps and agent platforms
- [ ] Agent identity and reputation
- [ ] Audit trails for compliance

---

## 🔭 The vision

Today, giving an AI agent a wallet means giving it **everything**. Tomorrow there will be millions of agents trading tokenized stocks, rebalancing portfolios and paying each other onchain. None of them should hold unrestricted keys.

**AgentGuard is building the authorization layer for autonomous finance:** the permission system that lets developers hand agents real capital without handing over control.

```
  CLI  ──▶  SDK  ──▶  Smart Wallet  ──▶  Network
 today     devs       onchain            shared security
           integrate  enforcement        infrastructure
```

**Why Robinhood Chain?** Robinhood is positioning its chain for AI agents that trade, swap, lend and transact with tokenized real-world assets, and it supports ERC-4337 account abstraction and session keys. Those are exactly the primitives programmable agent permissions need. AgentGuard's job is to make them developer-friendly: intent analysis, configurable policy and transaction authorization in one layer.

> AgentGuard doesn't claim to have invented transaction security. Its edge is the combination: **agent-intent analysis + configurable wallet policy + authorization**, packaged for developers building agents.

---

## 🏗️ Project structure

```
src/
├── cli.ts              # entry point (commander)
├── index.ts            # programmatic API: guard(), evaluate(), …
├── core/
│   ├── decoder.ts      # calldata → typed action (viem)
│   ├── engine.ts       # deterministic policy rules + decision
│   ├── analyzer.ts     # AI / offline intent analysis
│   ├── policy.ts       # YAML schema (zod) + loader
│   ├── tokens.ts       # token limits and outflows
│   ├── approvals.ts    # human approval queue
│   ├── amount.ts       # ETH / wei parsing
│   └── ledger.ts       # persistent spend ledger + authorize()
├── server.ts           # HTTP authorization API (agentguard serve)
├── commands/           # init · inspect · simulate · serve · approvals · ledger · policy · demo
├── ui/render.ts        # terminal reports
└── demo/scenarios.ts   # the five demo transactions
examples/               # sample policy + transactions
test/                   # vitest suite
```

```bash
npm test          # run the test suite
npm run dev -- inspect examples/transactions/01-permitted-swap.json -p examples/agentguard.yaml
```

---

## 🤝 Contributing

AgentGuard is early, and this is the best time to shape it. Issues, rule ideas, new decoders and policy templates are all welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

**⭐ Star the repo** to follow along. New features ship every week.

---

<div align="center">

**AgentGuard** · the authorization and security layer for autonomous financial agents.

<sub>AgentGuard is experimental software. It does not hold keys or sign transactions. Demo addresses are illustrative and not real deployments. Always review your policies.</sub>

</div>
