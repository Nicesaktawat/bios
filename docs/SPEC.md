# Proactive Longevity Collective
## Final Architecture & Hackathon MVP Freeze

**Status:** Proposed specification — not a deployed system or clinically validated product  
**Version:** 1.0 · 26 December 2026  
**Core principle:** Individual Intelligence, Collective Economics, Programmable Trust.

> An AI-powered, privacy-first network that turns personal health data into affordable, trustworthy, real-world preventive action.

## 1. Problem & Real-World Value

### The Proactive Healthcare Gap

People may delay preventive care because of cost, uncertainty about what action to take, unclear service value, or lack of confidence in providers. Missing opportunities for appropriate early intervention and follow-up can contribute to disease progression and premature mortality.

Evidence for the scale of the broader problem:

- WHO estimated 18 million premature deaths (before age 70) from noncommunicable diseases in 2021.
- WHO and the World Bank reported that 2.1 billion people experienced financial hardship from out-of-pocket healthcare spending in 2022.
- A Lancet analysis estimated 3.6 million deaths attributable to non-use of healthcare in 137 low- and middle-income countries in 2016.

These figures describe different populations and outcomes. They must not be added together or presented as deaths caused by distrust, lack of escrow, or problems this prototype has already solved. Trust and willingness to participate in the proposed model are hypotheses to validate locally.

**Mission:** Make proactive healthcare affordable, trustworthy, private and actionable before preventable health risks progress.

**Target user:** People with health data or preventive-care goals who need help finding appropriate, affordable local services.

**North Star:** Users who complete an appropriate, verified preventive-care action. Long-term clinical benefit requires separate evaluation.

Sources:
- [WHO — Noncommunicable diseases (2025)](https://www.who.int/news-room/fact-sheets/detail/noncommunicable-diseases)
- [WHO / World Bank — UHC Global Monitoring Report 2025](https://www.who.int/teams/health-financing-and-economics/global-monitoring-report/2025)
- [Kruk et al., The Lancet (2018)](https://pubmed.ncbi.nlm.nih.gov/30195398/)

## 2. Product Positioning

- **Longevity is the objective:** health data, preventive plans, progress and follow-up.
- **Personal AI is the interface:** an independent agent representing each individual.
- **Collective purchasing is the economic mechanism:** members gain purchasing leverage while keeping separate balances.
- **PayFi is the settlement layer:** programmable service agreements and milestone-based escrow.
- **Kleros is the dispute layer:** accessible for eligible service-payment disputes, not routine decision-making or medical diagnosis.

The product is not an insurer, investment fund, medical diagnosis engine or promise of improved health outcomes.

## 3. Frozen System Architecture

No central AI agent, no central procurement agent and no shared medical-record database. A rules-based treasury contract manages economic rights, not clinical decisions.

```mermaid
flowchart TD
    U["Member / Personal Wallet"] --> PA["Personal AI Agent (private)"]
    U -->|"Member-authorized commitment"| T["Programmable Health Treasury"]
    H["Private biomarkers / health history / goals"] <-->|"Local data access"| PA
    PA <-->|"Discover / negotiate / book"| LA["Lab Agent"]
    PA <-->|"Discover / negotiate / book"| FA["Fitness Agent"]
    PA <-->|"Discover / negotiate / book"| NA["Nutrition Agent"]
    LA -->|"Private signed lab results"| PA
    FA -->|"Private delivery evidence"| PA
    NA -->|"Private delivery evidence"| PA
    T -->|"Eligibility / aggregate buying power"| PA
    T -->|"Verified volume / member benefit rules"| P["Provider pricing rules"]
    P --> LA
    P --> FA
    P --> NA
    U -->|"Approve terms and spending"| E["Service-specific Escrow"]
    LA --> E
    FA --> E
    NA --> E
    T -->|"Authorized commitment only"| E
    E -->|"Verified delivery / agreed milestone"| S["Provider settlement + platform fee"]
    E <-->|"Disputed amount / limited evidence / ruling"| K["Kleros Arbitration"]
    E -->|"Refund when entitled"| U
    PA -->|"Progress tracking / next action"| H
```

### Three isolated layers

| Layer | Responsibility | Data |
|---|---|---|
| Private intelligence | Personal Agent: interpret health records, propose appropriate next steps, negotiate and track progress | Local health data and personal goals |
| Shared economics | Treasury contract: individual balances, permissions, commitments, withdrawal rules, aggregate purchasing eligibility | Minimal financial and eligibility data only |
| Programmable trust | Individual service agreements, escrow, evidence and dispute resolution | Minimal agreement and settlement state |

**Important:** The treasury does not select care, share medical records or autonomously spend a member’s balance. Every material commitment requires the member's authorization.

## 4. Personal Agent and Longevity Scope

| Theme | Inputs | Proposed capability |
|---|---|---|
| Metabolism | Glucose, HbA1c, prior lab reports | Track biomarker history; flag the need for professional follow-up |
| Movement | Steps, training, heart rate, HRV | Track activity and recovery trends |
| Sleep | Sleep duration, bedtime, wake time | Track routine and sleep trends |
| Nutrition | Meal log, photos, nutritional estimates | Track habits and support suitable nutrition goals |
| Thriving | Goals, habits, protocol history | Manage and track preventive-care actions |

MVP focuses on **Metabolism + Thriving**, with lab-results upload, a personal health timeline, and an actionable service plan. Nutrition, fitness, sleep and other Longevity Month topics are extensible catalog items, not mandatory working integrations.

Use manual input, synthetic sample reports, and CSV upload. No clinical AI diagnosis, treatment prescription, indiscriminate testing, or interpretation that substitutes for a qualified professional. Testing recommendations must be appropriate to the individual and supported by professional guidance.

## 5. Treasury and Collective Purchasing

### Membership onboarding

1. Join at no charge; create a Longevity Passport privately.
2. See an initial plan, verified provider offers and transparent pricing.
3. Choose a voluntary health budget.
4. Authorize a deposit or a service-specific commitment once value or terms are clear.
5. Retain ownership of uncommitted balances; withdrawal is governed by transparent contract rules.

A member may optionally repeat their budget commitment monthly. No automatic wallet debit in the MVP. No member finances another member's care, and no guaranteed insurance coverage.

### Economic scaling mechanism

- Providers publish their own standard prices, capacity, minimum acceptable prices, and volume tiers.
- Contract or protocol counts only valid, unique, authorized booking commitments (not mere account registrations).
- Personal Agents directly negotiate and accept offers using membership eligibility or verified aggregate volume.
- A threshold-based offer can activate when the agreed minimum commitment is reached before a deadline.
- If the threshold is not reached, release or refund the reserved amount under pre-agreed rules.
- Prevent double counting, duplicate commitments, manipulation and last-minute cancellation abuse.
- A large treasury balance alone does not guarantee discounts; providers require credible demand or commitments.

Illustrative lab offer (not a real quotation):

| Verified bookings | Price/member |
|---:|---:|
| 1–4 | THB 1,500 |
| 5–9 | THB 1,300 |
| 10+ | THB 1,100 |

### Financial invariants

- Member balances remain separate even if purchasing power is aggregated.
- Available balance = deposited balance minus authorized active commitments and settled spending, plus eligible refunds.
- No double spending; no use of a member's funds without authorization.
- No yield generation, speculative investments, cross-member lending, or risk pooling in the MVP.
- Treasury funds are not platform revenue.

## 6. Provider Side

Providers publish a service catalog, standard price, volume tiers, capacity, fulfillment timing, cancellation terms, and evidence requirements.

The Lab Agent:
1. Responds to availability and price requests from Personal Agents.
2. Accepts authorized service agreements.
3. Performs the agreed test through the real provider workflow.
4. Delivers signed reports privately to the member's Personal Agent.
5. Submits minimal fulfillment evidence for settlement.

Raw test results must not be sent to the treasury, a global procurement agent, or the public blockchain. Fitness and nutrition providers use equivalent service-specific delivery workflows.

## 7. Milestone Escrow and Kleros

### Settlement state machine

```mermaid
stateDiagram-v2
    [*] --> Proposed
    Proposed --> Funded: member approves and locks funds
    Proposed --> Cancelled: offer expires or is rejected
    Funded --> InProgress: booking starts
    InProgress --> EvidenceSubmitted: provider submits delivery evidence
    EvidenceSubmitted --> Settled: accepted or agreed review window expires
    EvidenceSubmitted --> Disputed: eligible party challenges
    Disputed --> Settled: authorized ruling releases funds
    Disputed --> Refunded: authorized ruling refunds funds
    Disputed --> SplitSettlement: authorized ruling splits funds
    Funded --> Refunded: valid cancellation or threshold failure
    Settled --> [*]
    Refunded --> [*]
    SplitSettlement --> [*]
    Cancelled --> [*]
```

- Use configurable service-specific milestones, not mandatory 70/30 for every service.
- Example: 70% after verified sample collection and 30% after delivery of the agreed lab report. For a simple lab test, a single post-delivery payment may be more appropriate.
- Never condition payment on desirable lab values or promise biological improvement.
- Terms specify evidence, deadline, dispute window, cancellation, fees and the dispute mechanism before authorization.
- Every eligible service agreement has a dispute path; Kleros is not invoked for successful routine transactions.
- Resolve minor disputes by consent, direct refund or partial settlement first where appropriate.
- For arbitration, use only the minimum non-sensitive evidence needed to determine contractual fulfillment, not medical diagnosis. If a case genuinely requires sensitive evidence that cannot safely be disclosed, use an appropriate confidential alternative rather than uploading raw records.
- Confirm the actual Kleros deployment, supported chain, fee and evidence visibility before using real contracts.
- If actual Kleros connectivity is not built, label the demo workflow as simulated; do not claim a live arbitration.

Reference: [Kleros Escrow Tutorial](https://docs.kleros.io/tutorials/escrow-tutorial)

## 8. Privacy and Safety Threat Model

| Risk | Mitigation |
|---|---|
| Central collection of raw health data | Local-first Personal Agent; no centralized health-data pipeline |
| Provider learns more than necessary | Selective disclosure with explicit consent |
| Service category reveals conditions | Aggregate demand counts; thresholding; minimal category disclosure; avoid rare-category public reporting |
| Public wallet links activity to identity | Do not publish identifiable health/service metadata; avoid unnecessary wallet linkage; clearly state remaining metadata leakage |
| Forged reports or evidence | Provider signatures, reference IDs, consent-based verification, dispute window |
| Unauthorized agent spending | Explicit user approval, spending ceilings, permitted actions, revocable authorization |
| Duplicate bookings / double spending | Unique commitment IDs, state transitions, balance invariants and expiry |
| Withdrawal or cancellation abuse | Pre-agreed reservation deadlines, refund rules, transparent balances |
| Misleading financial claims | No promised yield, guaranteed savings, or insurer terminology |
| Unsafe health guidance | Appropriate professional review, evidence-based scope, no diagnosis or emergency-care delay |
| Contract, key or privacy compromise | Testnet first, least privilege, contract review and security testing before handling real funds |

No anonymity guarantee. On-chain hashes can also leak information when derived from predictable input; do not publish raw records or simplistic hashes of health data.

## 9. Business Model

Free onboarding; platform earns a transaction fee on successfully settled services. Illustrative provider-side fee: 5%, disclosed before agreement. Optional premium features or B2B membership are later opportunities.

| Example | Amount |
|---|---:|
| Standard price | THB 3,000 |
| Assumed member price | THB 2,400 |
| Assumed customer saving | THB 600 (20%) |
| Platform gross fee (5% of THB 2,400) | THB 120 |
| Provider net before its own costs | THB 2,280 |

Operating costs: AI, hosting, blockchain gas, payment conversion, provider onboarding, support, arbitration, clinical governance, privacy compliance and security audits. Pricing, discounts and fee percentages are hypotheses, not confirmed terms. Transaction fees are gross revenue, not profit.

## 10. Competitive Positioning

Existing analogues demonstrate pieces of the idea:
- CrowdHealth — community funding and health-cost negotiation.
- Function Health — preventive testing and personalized plans.
- InsideTracker — biomarker and wearable-driven health insights.
- Costco / Sesame — member pricing for healthcare services.

Our proposed differentiation: independent personal agents, local-first health records, programmable member balances and group economics, and dispute-enabled settlement. This is not a verified claim of being the world's first.

## 11. Hackathon MVP: One complete Lab journey

### Required demo

1. Member creates a private passport using synthetic lab data.
2. Personal Agent creates a health goal and appropriate follow-up suggestion.
3. Member joins the treasury and authorizes a testnet commitment.
4. Lab publishes a volume offer; agents discover and negotiate directly.
5. Verified commitments activate group pricing.
6. Member approves an agreement, receives a ticket and locks testnet payment.
7. Lab Agent sends a synthetic signed result and limited delivery evidence.
8. Personal Agent updates the private health timeline.
9. Escrow settles the normal transaction.
10. Demonstrate a separate disputed transaction through the actual supported Kleros flow if feasible; otherwise clearly labeled simulation.

### Four-hour suggested execution

| Time | Deliverable |
|---|---|
| 0:00–0:45 | Member/profile UI, synthetic dataset, lab provider catalog |
| 0:45–1:45 | Direct agent workflow, offer terms, volume commitment and pricing |
| 1:45–2:45 | Testnet treasury and escrow, provider evidence and settlement |
| 2:45–3:30 | Dispute path, integration verification, end-to-end testing |
| 3:30–4:00 | Demo hardening, metrics, pitch and limitations |

Conduct user/provider interviews in parallel if team capacity permits. Prefer a complete working testnet journey over numerous simulated integrations. No real money, medical diagnosis, raw sensitive records, yield vault, or live clinical promises.

### Out of scope

Central AI treasury manager, insurer-style risk pooling, yield investment, production health-record integration, autonomous real-money spending, all Longevity Month themes at once, and actual clinical-outcome claims.

## 12. Real-world validation and judging

| Target | Evidence |
|---|---|
| Problem | At least 5 user interviews: actual barriers and willingness to act |
| Provider relevance | At least 2 outreach conversations; obtain specific pricing rules or written willingness where possible |
| Economic value | Compare genuine standard and agreed member price for the same service |
| Implementation | One reproducible end-to-end workflow; testnet transaction IDs where applicable |
| Privacy | Demonstrate that treasury does not receive raw biomarkers |
| Trust | Show ordinary settlement and an eligible dispute path |
| Impact | Measure enrollment, intent-to-book, booking completion, savings, and time-to-action |

Five interviews and two providers are proposed pilot targets, not completed field evidence. Do not invent quotations or savings.

Judging criteria: Problem & Real-world Value 30%, Implementation & Usability 30%, Innovation & Creativity 20%, Sustainability 15%, Presentation 5%.

Aim for a complete, honest story: health data → private plan → verified purchasing power → service agreement → action → evidence → follow-up. No award outcome can be guaranteed.

## 13. Final pitch

> Millions of people face barriers to timely healthcare. Having health data is not enough if people cannot turn it into an affordable and trustworthy action.
>
> Proactive Longevity Collective gives every individual a private personal agent that connects health goals to real local services. Members combine purchasing power without pooling their medical records or surrendering control of their individual budgets. Providers compete on transparent offers, while programmable escrow and dispute resolution make service delivery accountable.
>
> Individual intelligence. Collective economics. Programmable trust.

## 14. Freeze decisions

- No central AI or centralized medical data.
- Treasury = rules-based economic coordination, not an insurance or investment fund.
- Personal Agent negotiates directly and receives results privately.
- Provider Agent publishes rules and delivers verified services.
- Kleros as an eligible dispute path for service agreements, not as every-message arbiter.
- Milestone settlement rather than biological-outcome guarantees.
- Start with a lab-focused MVP; expand only after the core flow works.
- Remove yield from the hackathon scope.
- Validate user demand and provider discounts; do not equate clinical benefit with successful payments.

**Remaining unknowns:** real provider willingness, member acquisition, actual transaction and arbitration fees, integration feasibility, legal/privacy obligations, contract security and long-term health outcomes. This specification is ready for prototyping, not production deployment.
