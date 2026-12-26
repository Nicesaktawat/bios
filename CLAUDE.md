# Proactive Longevity Collective

Hackathon MVP. `docs/SPEC.md` is the frozen source of truth for scope: read it before designing or building a feature, and raise conflicts with it instead of silently diverging.

- `docs/ARCHITECTURE.md`: components, contracts, agent APIs and the decisions behind them (proposed)
- `docs/BACKEND_SPLIT.md`: folder ownership and checkpoints. Stay inside your owner's folders.

## The one journey we are building

Synthetic lab data → private plan → treasury commitment → group price activates → signed agreement and escrow → lab result and evidence → settlement → timeline update. Plus one separate disputed transaction. (SPEC section 11)

A complete working journey beats more integrations.

## Three isolated layers

| Layer | Owns | Must never hold |
|---|---|---|
| Personal Agent (private, per member) | Health records, goals, negotiation, timeline | Authority to spend without member approval |
| Treasury (contract) | Separate member balances, commitments, group pricing | Health data, care decisions |
| Escrow and disputes (contract) | Agreement state, settlement, rulings | Raw results or medical evidence |

## Hard rules

- No central AI agent and no shared health database.
- Raw biomarkers and reports never reach the treasury, the chain or a central service. Do not publish plain hashes of health data either; predictable input can be guessed.
- Every deposit, commitment and agreement needs explicit member authorization.
- Member balances stay separate: no pooling, lending, yield or double spending.
- Payment depends on service delivery, never on lab values or health improvement.
- No diagnosis, prescription or treatment advice.
- Testnet and synthetic data only. No real money, real patient records or secrets in the repo.
- If a dispute does not run through a real Kleros deployment, label it "simulated" in the UI and the pitch.

## Out of scope

Risk pooling, yield, production health-record integration, autonomous real-money spending, and non-lab services (fitness, nutrition, sleep) beyond catalog placeholders.
