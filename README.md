# BIOS

BIOS coordinates preventive-care group bookings. Members pay their lab directly. The MVP covers one metabolic lab panel.

## Run

```sh
npm ci
npm run dev
```

Open [BIOS](http://127.0.0.1:3000). The frontend proxies its API to the backend on port 3001. Development defaults to an isolated SQLite demo with live event updates, three member profiles, three lab profiles, and a seeded campaign agent.

## Demo

1. Open **Health Vault** and import a demo report. The optional private profile stays in IndexedDB.
2. Open two separate member browser sessions. Choose different accounts with **Switch workspace**.
3. In both sessions, open **Campaigns**, connect the agent, and join the same lab campaign. Use the same location and availability. Joining sends the quote request automatically.
4. In a third browser session, open **Quote requests** as a lab, connect the provider agent and save catalog rules. The agents exchange quotes and counteroffers automatically when qualifying demand reaches the group minimum.
5. Each member approves the exact offer. The lab confirms the current group. Open **Bookings** to see the signed ticket and authenticated QR link.
6. The lab marks the service delivered. A member who opted in can import the synthetic result, then confirm delivery.
7. **Report issue** sends a limited evidence category to the lab. The lab can respond and the member can close the issue. Kleros arbitration is reserved for the team.

## Authenticated Convex mode

- In Clerk, configure the `convex` JWT template. Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `NEXT_PUBLIC_CONVEX_URL` in `frontend/.env.local`.
- Set `BIOS_CONVEX_URL` and `BIOS_DEMO_MODE=false` in `backend/.env.local`. Set `CLERK_JWT_ISSUER_DOMAIN` in the Convex deployment and run `npx convex dev --typecheck disable` from `backend/`. Run the Convex type check from the root.
- New accounts are created as members on first sign-in. Assign providers through the operator-only `coordination:provision` mutation before their first sign-in. Keep the token identifier in the form `issuer|Clerk user ID`. A user connects their agent from the UI. Providers set their actual rules in **Service catalog** before quoting.

```sh
cd backend
npx convex run coordination:provision '{"tokenIdentifier":"https://your-clerk-issuer.example|user_example","name":"Example lab","role":"provider"}'
```

The shared coordination store contains scoped agent IDs, demand, campaign terms, messages, offers, tickets and limited fulfillment references. Matching uses the service, region and availability, with one active request per member per campaign. Negotiation uses the authenticated members’ budget caps and each connected provider’s location, availability, price limits, capacity, and minimum group size. Quoting is automatic. Members and providers approve bookings separately. The store is bounded for the prototype.

[Convex Next.js integration](https://docs.convex.dev/client/nextjs/app-router)

## Service configuration

Set secrets in `backend/.env.local` or the deployment secret store. See [.env.example](.env.example).

- **OpenAI** — set `OPENAI_API_KEY` and optionally `OPENAI_MODEL`. Personal chat sends the message the member submits. Sharing a vault summary requires separate approval. Stored conversations and raw vault records are excluded from the automatic API context. The network review sends only permitted campaign aggregates and the lab’s own limits. Each role has a constrained action list and responses are validated. Agent advice never signs, books, or changes state. Without a key, network reviews use labeled deterministic output.
- **Sepolia** — deploy [DemandRegistry.sol](backend/contracts/DemandRegistry.sol) to Sepolia with an authorized testnet wallet. Set `BIOS_ETH_RPC_URL`, `BIOS_REGISTRY_ADDRESS` and the same `BIOS_REGISTRY_COMMITMENT_SECRET` in both the Next.js backend and Convex environment. Generate the shared secret with `openssl rand -hex 32`. Use **Register on-chain** or **Record on-chain** to explicitly submit from a wallet. BIOS checks the network, receipt, confirmations, event and wallet authorization. Registration is optional for demo booking. No deployed contract or live receipt is supplied.
- **Tickets** — set `BIOS_TICKET_SIGNING_KEY` to a server-controlled Ed25519 private key. For example, generate one with `openssl genpkey -algorithm ED25519` and store the PEM as a secret. Demo mode uses an ephemeral key when absent. Tickets include authenticated approval timestamps and an application signature. A third party must trust the operator’s pinned public key to establish issuer authenticity. The member QR opens the booking for a participant session. The clinic scans that QR, or opens the ticket link while signed in as the provider, to redeem the booking.

[OpenAI Structured Outputs](https://platform.openai.com/docs/guides/structured-outputs) · [Viem receipt API](https://viem.sh/docs/actions/public/getTransactionReceipt)

## Boundaries

Health records, questionnaire answers, and agent chat stay in the current browser vault by default. IndexedDB is unencrypted. Export and deletion operate on the current account. Demo reports are synthetic. Real medical report delivery, funded transactions, and arbitration are outside this implementation.

## Checks

```sh
npm test
npx tsc -p backend/convex --noEmit
npm run build
npx playwright install chromium
npm run test:e2e
```

Set `BIOS_BROWSER_CHANNEL=chrome` to use local Chrome. Tests start separate services and a temporary SQLite database.
