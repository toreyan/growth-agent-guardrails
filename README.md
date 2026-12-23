# growth-agent-guardrails

**Deterministic Layer-1 policy gates (`$0` LLM cost) for AI growth and marketing agents.**

LLMs are strong at synthesizing creative ideas and proposing hypotheses, but terrible at enforcing hard financial and statistical boundaries reliably. This standalone TypeScript library acts as a deterministic pre-execution gate between an AI growth agent's proposed mutation and live ad-platform or product-experiment writes.

![CLI Demo](./demo.gif)

## Architecture

```mermaid
flowchart LR
    A["AI Growth Agent Proposal (Typed Intent)"] --> B["Deterministic Policy Gate ($0)"]
    B -->|"All Invariants Pass"| C["APPROVED + SHA-256 Receipt"]
    B -->|"Any Threshold Breached"| D["BLOCKED + Violation Codes"]
    C --> E["Execute API / Experiment Write"]
```

## Enforced Invariants

| Gate | Violation Code(s) | What It Prevents |
|---|---|---|
| **Spend Envelope** | `MAX_DAILY_SPEND_EXCEEDED` | Budget increases or new launches exceeding portfolio daily cap |
| **Step Delta Cap** | `MAX_STEP_DELTA_EXCEEDED` | Single-step budget spikes beyond max allowed `%` delta |
| **Unit-Economics Breakers** | `CPA_CIRCUIT_BREAKER_TRIPPED`, `ROAS_FLOOR_BREACHED` | Scaling campaigns whose trailing CPA or ROAS breaches targets |
| **Defensive Pause Exemption** | `DEFENSIVE_PAUSE_EXEMPTION` | Always permits `pause_campaign` even when breakers are tripped |
| **Experiment Mutex** | `EXPERIMENT_MUTEX_CONFLICT` | Overlapping tests on the same channel or landing surface |
| **Statistical Power Gate** | `MIN_RUNTIME_DAYS_NOT_MET`, `MIN_SAMPLE_SIZE_NOT_MET`, `STATISTICAL_SIGNIFICANCE_NOT_MET` | Early-stopping A/B tests before runtime, sample size, and two-sided z-test significance pass |
| **Audit Trail** | `receiptHash` | Canonical SHA-256 hash over mandate, intent, decision, and stats |

## Quick Start

Requires [Bun](https://bun.sh). Zero external runtime dependencies.

```bash
bun install
bun run typecheck
bun test
bun run demo
```

### Evaluate Custom JSON Payloads

```bash
bun run check --mandate ./mandate.json --state ./state.json --intent ./intent.json
```

Exits `0` if `APPROVED`, `2` if `BLOCKED`.

## License

MIT
