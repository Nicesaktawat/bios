# Backend split

Design: [ARCHITECTURE.md](ARCHITECTURE.md). Each person owns folders, so two people never edit the same file.

## Three devs

| | Dev 1: Money | Dev 2: Member | Dev 3: Lab |
|---|---|---|---|
| **Owns** | `contracts/`, `packages/protocol/src/chain/`, `apps/chain-feed/` | `apps/personal-agent/` | `apps/lab-agent/`, `scripts/`, `packages/protocol/src/messages/` |
| **Builds** | Treasury, escrow, Kleros, deployment, chain client, event feed | Passport, CSV import, plan, negotiation, timeline, disclosure log | Catalog, quotes, signed terms, bookings, reports, evidence, scripted members |
| **SPEC demo steps** | 3, 5, 9, 10 | 1, 2, 8 | 4, 6, 7 |
| **Best fit** | Most comfortable with Solidity | Product and AI | Backend and integration |

### Dev 1: Money

1. Foundry setup, minimal Kleros V2 interface, mock USDC and mock arbitrator.
2. `LongevityTreasury` with tests: tiers, failed offer, double commit, withdrawing reserved funds.
3. `ServiceEscrow` with tests: every row of the state table, plus wrong-caller cases.
4. Export ABIs, chain client and the one-command local chain.
5. Deploy to Arbitrum Sepolia, register the dispute template, open one real dispute early.
6. `chain-feed`.

**Done when:** the balance invariant holds under fuzzing, and the full journey runs from a script on the local chain.

### Dev 2: Member

1. SQLite schema, passport, CSV import with a synthetic dataset.
2. Rule-based flags and plan. Wording stays at "discuss with a professional".
3. Offer matching and negotiation against a fake lab.
4. `TxIntent` for commit, open, accept and dispute.
5. Fetch the report, verify signature and commitment, update the timeline.
6. Disclosure log.

**Done when:** the journey works against the real lab agent, and a test proves that no biomarker value appears in any outgoing request or LLM prompt.

### Dev 3: Lab

1. Message types, EIP-712 `Terms` and `AgentDelegation`, sign and verify helpers. **Do this first; everyone needs it.**
2. Catalog and `createOffer`.
3. Quotes with a price floor, returning signed terms.
4. Booking checks, ticket, synthetic signed report, delegated-only download.
5. `start`, `submitEvidence`, `closeOffer`, and the demo controls.
6. Four scripted members, and one end-to-end script.

**Done when:** one command runs both the normal and the disputed journey.

## Two devs

| | Dev A: Money and lab chain work | Dev B: Agents |
|---|---|---|
| **Owns** | `contracts/`, `packages/protocol/`, `apps/chain-feed/`, `scripts/` | `apps/personal-agent/`, `apps/lab-agent/` |
| **Also does** | Lab transactions as chain client functions: `createOffer`, `closeOffer`, `start`, `submitEvidence` | Calls those functions from the lab agent |

With two people, cut in this order: `chain-feed` (use Arbiscan), LLM negotiation (use fixed rules), the disclosure log screen.

## Agree on these before splitting up

Sit together until these are merged. After that, a change needs a message to everyone.

1. The `Terms`, `AgentDelegation` and `TxIntent` types.
2. The Solidity interfaces of both contracts.
3. Request and response types for the two agent APIs.
4. The commitment formula: `keccak256(abi.encode(salt, digest))`.

Then nobody waits: Dev 2 uses a fake lab, Dev 3 uses the mock chain, and Dev 1 uses scripts.

## Checkpoints

Feature freeze Sun 27 Dec 02:00, submission 08:00 ICT.

| By | Must be true |
|---|---|
| Sat 13:00 | Shared types and interfaces merged |
| Sat 17:00 | Contracts pass tests; each agent works against its fake |
| Sat 20:00 | Normal journey runs end to end on the local chain |
| Sat 22:00 | Same journey on Arbitrum Sepolia; one real dispute open |
| Sun 00:00 | Disputed journey done, UI connected |
| Sun 02:00 | Freeze. Rehearse and submit only |

If Sat 20:00 slips, drop the two-dev cut list first. Never drop settlement or the privacy test.

## Still unowned

This covers the backend only. Suggested UI owners: Dev 2 for the member UI, Dev 3 for the lab console, Dev 1 for the public dashboard.
