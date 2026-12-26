# Backend architecture

Implements the Lab journey in [SPEC.md](SPEC.md) section 11. Who builds what: [BACKEND_SPLIT.md](BACKEND_SPLIT.md).

**Status:** the web app runs the whole journey against the contracts, tested in a browser on a local chain. How to run it: [TESTING.md](TESTING.md).

## 0. What is built, and where it differs

Sections 1, 4 and 5 describe the original plan with a separate agent process per member and lab. The app that was built is different, and this section wins where they disagree. Sections 2, 3, 6 and 7 still apply, apart from the rows below.

```mermaid
flowchart LR
    M["Member's browser<br/>health vault, decryption key"] -->|"signed by the member's wallet"| C["Treasury and escrow"]
    L["Lab's browser"] -->|"signed by the lab's wallet"| C
    M <-->|"requests, approvals"| S["Coordination store<br/>SQLite demo or Convex"]
    L <-->|"offers, encrypted passes and reports"| S
    C -->|"payment status"| M
    C -->|"payment status"| L
    C <--> K["Kleros V2"]
```

| Topic | SPEC or original plan | Built |
|---|---|---|
| Coordination | Agents talk directly, no central backend | One shared store for demand, offers and links. It holds no health data, wallet keys or readable reports |
| Price | Volume tiers | One price, negotiated for the group, that activates at the lab's minimum. On chain: one tier plus `minCommitments` |
| Negotiation model | Claude (decision 2) | OpenAI, given prices, group size and the lab's limits. Code enforces the limits afterwards |
| Lab signing | Lab agent with its own key | The lab's browser wallet |
| Report delivery | Direct download from the lab agent | Encrypted in the lab's browser (P-256, HKDF, AES-GCM) for one member, passed through the store |
| Public dispute evidence | Reason code and deadlines | Also how many tests were ordered and delivered, as counts only |

The team should decide whether to update SPEC sections 3 and 5 to match.

**Who checks what.** The store does not verify wallet claims. The member's browser compares the on-chain offer with the screen before paying. The lab's browser checks every reservation before signing. The contract enforces the rest.

**Deadlines.** `closesAt` is the campaign close and `uncommitBy` 24 hours before it. `bookBy` and `quoteExpiry` are the appointment, `cancelBy` 24 hours before it, and `deliverBy` 3 days after it. The review window is 3 days.

**Known gaps.** Partial-refund offers exist in the contract but not in the app. A disputed booking keeps using the lab's capacity after the ruling. A member who clears all browser storage can no longer open old passes and reports.

## 1. Components

```mermaid
flowchart LR
    subgraph device["Member's own machine"]
        W["Browser wallet"]
        UI["Member UI"]
        PA["personal-agent<br/>+ local SQLite"]
        UI --> PA
        UI --> W
    end
    subgraph lab["Lab's machine"]
        LA["lab-agent<br/>+ lab SQLite"]
    end
    subgraph chain["Arbitrum Sepolia"]
        T["LongevityTreasury"]
        E["ServiceEscrow"]
        K["Kleros V2 court"]
        T <--> E
        E <--> K
    end
    F["chain-feed<br/>public events only"]
    PA <-->|"quote, booking, signed report"| LA
    W -->|"member-signed transactions"| T
    W -->|"member-signed transactions"| E
    LA -->|"offers, start, evidence"| chain
    chain --> F
```

| Component | Job | Stores |
|---|---|---|
| `contracts/` | Balances, offers, group pricing, escrow, disputes | Money and state only |
| `packages/protocol` | Shared types, EIP-712 signing, ABIs, chain client | Nothing |
| `apps/personal-agent` | Passport, plan, negotiation, timeline. One process per member | Health data, on that member's machine |
| `apps/lab-agent` | Catalog, quotes, bookings, signed reports, evidence | Bookings and reports the lab itself produced |
| `apps/chain-feed` | Turns contract logs into a live event stream for the dashboard | Nothing private |

There is no central backend. `chain-feed` can be switched off and the journey still works.

**Stack:** bun workspaces, TypeScript, Hono, viem, zod, SQLite, Foundry.

## 2. Decisions

| # | Decision | Why |
|---|---|---|
| 1 | The agent never holds the member's wallet key. It returns an unsigned `TxIntent`, and the member signs in their wallet. | "No spending without authorization" is then enforced by design, not by a prompt. |
| 2 | Biomarker values never go into an LLM prompt. Fixed code flags out-of-range values locally. Claude sees only an allow-listed set of fields: goal label, offers, prices, slots. | The Claude API is off-device. Sending lab values to it would break the local-first claim. |
| 3 | `Proposed` and `Cancelled` stay off-chain, as a quote signed by the lab. The first on-chain state is `Funded`. | Saves transactions and exposes less metadata. |
| 4 | A commitment reserves the highest tier price. The difference returns to the member's balance when the agreement opens. | The final group price is unknown at commit time. |
| 5 | One payment per lab test, after the report is delivered. No 70/30 split in the MVP. | SPEC section 7 allows this for simple tests, and it halves the escrow states. |
| 6 | The chain gets salted commitments, `keccak256(salt, digest)` with a random 32-byte salt, never a plain hash of a report. | Lab values are guessable, so plain hashes leak. |
| 7 | Real Kleros V2 on Arbitrum Sepolia, with a mock arbitrator for local tests. | It is the only V2 testnet with a full deployment, so the dispute can be real. |
| 9 | Agent reasoning stays on the member's machine and never enters `chain-feed`. | It can reveal health information. |
| 10 | Autopilot is optional. The agent gets its own small wallet, which the user fills once from their own wallet. Fixed code in the app, not the contract, checks a limit before each reservation, and the agent only reserves, pays, publishes and signs bookings. The agent never starts the service, confirms delivery or opens a dispute. | Removes the repeated wallet prompts. The loss is limited to what the user put in, and decision 1 still holds for the user's own wallet. The key is stored unencrypted in the browser, so this is for test money only. |
| 8 | The app shows and charges small demo prices in test USDC, with a list price of 1.50 USDC. | Testnet USDC is limited. The UI labels them as testnet demo prices. The store and the agents' prompts still count 1 USDC as THB 1,000, which users never see. |

## 3. Contracts

### LongevityTreasury

```solidity
struct OfferInput {
    uint32[] tierMinCounts;   // [1, 5, 10], first is always 1
    uint256[] tierPrices;     // [1_500000, 1_300000, 1_100000], never increasing
    uint32 minCommitments;    // offer fails below this
    uint32 capacity;
    uint64 uncommitBy;        // commitments are final after this
    uint64 closesAt;
    uint64 bookBy;            // unused commitments can be released after this
    bytes32 serviceRef;       // opaque random id, not a readable test name
}

function deposit(uint256 amount) external;
function withdraw(uint256 amount) external;                 // available balance only
function createOffer(OfferInput calldata) external returns (uint256 offerId);
function commit(uint256 offerId) external returns (uint256 commitmentId);
function uncommit(uint256 commitmentId) external;           // up to uncommitBy
function closeOffer(uint256 offerId) external;              // see rules
function releaseCommitment(uint256 commitmentId) external;  // offer failed, or bookBy passed

function consume(uint256 commitmentId, address member, address provider, uint256 price) external; // escrow only
function credit(address member, uint256 amount) external;   // escrow only, refunds
```

- One active commitment per wallet per offer. A commitment needs reserved funds, not just an account.
- The provider may close once `minCommitments` is reached. After `closesAt`, anyone may close.
- Closing fixes the price from the count at that moment, or marks the offer failed.
- `consume` moves the agreed price to the escrow and returns the rest of the reservation to the member. The price may be below the tier price, never above it.
- Invariant to fuzz: `sum(available) + sum(reserved) == USDC held by the treasury`. Send all USDC in through `deposit`; direct transfers are not credited.

### ServiceEscrow

```solidity
struct Terms {
    bytes32 agreementId;      // random
    address member;
    address provider;
    uint256 commitmentId;
    uint256 price;
    uint16 feeBps;            // 500 = 5%, paid from the provider's side
    uint64 quoteExpiry;
    uint64 cancelBy;
    uint64 deliverBy;
    uint32 reviewWindow;      // seconds, 1 hour to 30 days
    bytes32 termsCommitment;  // salted commitment to the readable terms
}

function open(Terms calldata, bytes calldata providerSig) external;          // member
function cancel(bytes32 id) external;                                        // see table
function start(bytes32 id) external;                                         // provider
function submitEvidence(bytes32 id, bytes32 evidenceCommitment) external;    // provider
function accept(bytes32 id) external;                                        // member
function finalize(bytes32 id) external;                                      // anyone, after the window
function refundExpired(bytes32 id) external;                                 // anyone, after deliverBy
function dispute(bytes32 id, string calldata evidenceURI) external payable;  // member, inside the window
function proposeSettlement(bytes32 id, uint256 toMember) external;           // either side
function acceptSettlement(bytes32 id, uint256 toMember) external;            // the other side
function rule(uint256 disputeId, uint256 ruling) external;                   // arbitrator only
```

| From | To | Trigger |
|---|---|---|
| – | Funded | `open`: member sends the lab-signed terms |
| Funded | Refunded | `cancel` by the member before `cancelBy`, or by the lab |
| Funded | InProgress | `start` |
| InProgress | EvidenceSubmitted | `submitEvidence` before `deliverBy` |
| Funded, InProgress | Refunded | `refundExpired` after `deliverBy` |
| InProgress, EvidenceSubmitted | Refunded | `cancel` by the lab, as a voluntary refund |
| EvidenceSubmitted | Settled | `accept`, or `finalize` after the review window |
| EvidenceSubmitted | Disputed | `dispute` inside the review window |
| Disputed | Refunded, Settled or SplitSettlement | `rule`: 1 refund, 2 pay the lab, 3 split 50/50. Ruling 0 (jurors refused) also splits |
| InProgress, EvidenceSubmitted, Disputed | Refunded, Settled or SplitSettlement | `acceptSettlement`: both sides agree on the split |

The spec's diagram has no exit when a lab starts work and then disappears. `refundExpired` adds one, so funds cannot get stuck.

Refunds go to the member's treasury balance, where they can be withdrawn. The platform fee applies only to the part paid to the lab.

### Settled while building

| Topic | Rule |
|---|---|
| Linking the contracts | The deployer calls `treasury.setEscrow` once. It can never change. |
| Platform fee | `open` rejects terms unless `feeBps` is exactly 500, so a lab cannot sign a lower fee. |
| `open` | Also checks that the commitment is the caller's own, unused, for this lab's successfully closed offer, before `bookBy`, and priced at or below the group price. |
| Review window | `open` rejects a window under 1 hour or over 30 days, so the member always has time to dispute. |
| Withdrawing a commitment | Each offer publishes `uncommitBy`, at most `closesAt`. After it, commitments are final, so nobody can leave at the last minute and raise the group price. |
| Agreed settlement | Either side proposes an amount for the member; the other accepts that exact amount. It also works while a dispute is open, so funds are not stuck if no ruling comes. A later ruling then moves nothing. Proposing does not extend the review window. |
| `Terms` in TypeScript | The type and signing helpers live in `packages/protocol/src/chain/terms.ts` and `lab.ts`. `messages/` should import them, not redefine them. |
| Refunds | The escrow approves the exact amount and `credit` pulls it, so a balance never rises without money behind it. |
| Kleros fee | `dispute` needs exactly `disputeFee()`. Kleros keeps any excess. |
| Dispute evidence | `dispute` forwards the text to the Kleros evidence module. The contract cannot check it, so always build it with `disputeEvidence` from `@plc/protocol/chain`. |
| Simulated rulings | Only on the local chain, where `TxIntent.summary` and every feed event (`simulatedCourt`) say so. The deployed escrow's court cannot be swapped for a mock. |
| Disputed demo booking | Uses its own second offer, because a wallet gets one commitment per offer. |

The signed `Terms` format is fixed by `IServiceEscrow.sol`, with a test vector in `packages/protocol/src/chain/fixtures/terms-vector.json`. `TxIntent.value` is wei as a decimal string.

## 4. Agent APIs

Requests between agents are signed by the agent's own key. The member authorizes that key once with an EIP-712 `AgentDelegation { member, agent, expiresAt }`. It allows quoting, booking and fetching reports. It grants no on-chain rights.

### personal-agent (binds to 127.0.0.1)

| Route | Purpose |
|---|---|
| `POST /passport` | Create the profile and goals, store the delegation |
| `POST /records/csv` | Import synthetic lab values |
| `GET /timeline`, `GET /plan` | History, and suggested next actions with a professional follow-up note |
| `GET /offers` | Offers from known labs, matched to the plan locally |
| `POST /commitments` | Returns a `TxIntent` |
| `POST /agreements` | Negotiates with the lab. Returns signed terms and a `TxIntent` |
| `POST /agreements/:id/accept`, `POST /agreements/:id/dispute` | Returns a `TxIntent` |
| `GET /disclosures` | Log of everything that left this device, and to whom |

`TxIntent = { chainId, to, data, value, summary }`. The UI shows the summary before the wallet opens.

### lab-agent

| Route | Purpose |
|---|---|
| `GET /catalog` | Services, on-chain offer ids, slots, evidence and cancellation terms |
| `POST /quotes` | `{ commitmentId, slot, targetPrice? }` returns signed `Terms` or a counter-offer |
| `POST /bookings` | `{ agreementId }`. Checks on-chain that it is funded, then issues the ticket |
| `GET /bookings/:id/report` | Signed report, only to the delegated agent for that booking |
| `POST /demo/bookings/:id/:action` | `start`, `complete` or `fail`. Demo control, loopback only |

Negotiation: the lab's price floor and capacity are checked in code. Claude may choose among allowed options and explain the choice, but cannot go below the floor or above the member's ceiling.

## 5. The journey

```mermaid
sequenceDiagram
    actor M as Member and wallet
    participant PA as personal-agent
    participant LA as lab-agent
    participant T as Treasury
    participant E as Escrow
    M->>PA: passport and CSV
    PA->>PA: flag values, build plan (local)
    LA->>T: createOffer
    PA->>LA: GET /catalog
    PA-->>M: suggested offer, TxIntent
    M->>T: deposit, commit (reserves 1.50)
    Note over T: four scripted members also commit
    LA->>T: closeOffer, 5 commitments, price 1.30
    PA->>LA: POST /quotes
    LA-->>PA: signed Terms
    M->>E: open(terms, signature)
    E->>T: consume: 1.30 to escrow, 0.20 back
    PA->>LA: POST /bookings
    LA-->>PA: ticket
    LA->>E: start
    LA->>LA: make synthetic signed report
    LA->>E: submitEvidence (salted commitment)
    PA->>LA: GET report
    PA->>PA: verify signature and commitment, update timeline
    M->>E: accept
    E->>LA: 1.235 to lab, 0.065 platform fee
```

The four scripted members use real testnet wallets and transactions. The demo must say they are scripted, not real users.

## 6. Kleros

- Arbitrum Sepolia, KlerosCore `0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479`, court 8 ("Agentic Commerce Court", small commercial disputes with AI-agent jurors), 3 jurors.
- Register our own dispute template, so jurors see our question and choices.
- `evidenceURI` is public forever. Build it from fixed fields only: agreement id, reason code, deadlines and the evidence commitment. No free text, test names or results.
- Fee: 0.00081 test ETH. Periods: evidence 15 min, commit 45, vote 30, appeal 45, so up to 2h15m plus the time to move between periods (read from the contract on 26 Dec 2026).
- That is too long for the stage. Open the dispute at least 3 hours beforehand and show its real state.
- Testnet jurors do vote: on 26 Dec 2026 the 25 newest disputes were all ruled, and four recent court 8 cases took about 70 minutes each.
- Public case pages: `https://v2-testnet.kleros.builders/#/cases/<disputeId>/overview`. `v2.kleros.builders` is mainnet, so do not use it.
- The live court site needs the older five-field `DisputeRequest` event, so the escrow emits both forms. It finds the question by `_templateId` and the evidence by `_externalDisputeID`, which must equal the id passed to `submitEvidence`. Contract and fork tests do not cover the site: after a deployment, open a case and check that its question and evidence both show.
- If no ruling arrives in time, show the live dispute as open and run the ruling on the mock, labelled **simulated**.

## 7. Known limits

- Wallet, provider address, amounts and timing are public. We hide the test name and results, not the fact that a wallet paid a lab.
- One person with several wallets can inflate a group count. Reserved funds make this costly, not impossible.
- Members can commit and then not book. The lab still honors the closed price for the others.
- A member who commits after `uncommitBy` cannot withdraw. Unused money comes back if the offer fails or after `bookBy`.
- `chain-feed` stays about 5 seconds behind on testnet and does not retract events after a longer reorg.
- The member pays the arbitration fee upfront and does not get it back in the MVP, even after winning.
- A salted commitment proves which report was delivered. It does not prove that the lab work was done well.
