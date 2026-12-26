# BIOS

**AI agents bargain for affordable health checkups as a group. The lab is paid only when it delivers, and Kleros jurors settle disagreements.**

Built at the ETHChiangmai & Longevity Hackathon 2026 for the **Longevity** and **Kleros: Build the AI Economy** tracks.

<!-- Add the demo video link here. -->

## The problem

Regular checkups show how your health changes over time, but one person has no power over the price, pays before seeing any result, and has little recourse if the report is incomplete.

## How it works

1. **Ask.** Tell your Personal Agent what you need and the most you will pay, for example "book a checkup in Chiang Mai, up to 0.15 USDC". You approve the plan once.
2. **Bargain.** Members who want the same place and time form a group. The group's agent and the lab's agent argue about the price in turns, and everyone in the group can read the conversation. Neither agent is told the other side's private limit.
3. **Pay safely.** Your agent reserves the place and pays into escrow from its own small wallet. It can never spend more than you put in that wallet. The app also refuses to reserve a place above your limit.
4. **Get tested.** The lab scans your signed Booking Pass, starts the service and sends an encrypted report that only you can open.
5. **Settle.** The app compares the report with the order. If it is complete, you confirm and the lab is paid. If a test is missing, you can open a Kleros case and jurors decide who gets the money. Results go into the Health Vault in your browser.

**What the agents never do:** start the service, confirm delivery or open a dispute. You can also pause the agent or take back money that is not in a booking.

**If nobody answers:** after the lab sends its evidence, the member has three days to confirm or open a dispute. After that, anyone can trigger the payment to the lab, so a silent member cannot block it. If the lab never delivers, the member can get a full refund after the deadline.

**Why Kleros:** if the member released the money, a member could keep the report and refuse to pay. If the lab released it, a lab could deliver half and still be paid. If BIOS decided, both would have to trust us.

## See it on chain (Arbitrum Sepolia)

| | |
|---|---|
| Escrow | [`0x987c…751A`](https://sepolia.arbiscan.io/address/0x987cB4ABac023BEEA724a58ca8CcB2fbcFF9751A) |
| Treasury | [`0xAae0…2eE5`](https://sepolia.arbiscan.io/address/0xAae0d6A34c8ce9dc99f853C491187c7d43D02eE5) |
| Kleros case with a ruling | [#264](https://v2-testnet.kleros.builders/#/cases/264/overview): the jurors split the payment |
| Kleros case, 4 of 5 tests delivered | [#276](https://v2-testnet.kleros.builders/#/cases/276/overview): opened from the app on 27 December 2026 |

## What is real and what is simulated

| Real | Simulated or limited |
|---|---|
| Contracts, escrow payments and refunds on a public test network | The money is test USDC. Prices are demo prices |
| Kleros V2 disputes in its testnet court, decided by its jurors | On the local chain the court is simulated |
| The agents' conversation comes from an OpenAI model. Code enforces both sides' limits | We set the group agent's discount targets for the demo. They are not market data |
| Reports are encrypted, and a sealed fingerprint is on chain | The health data is synthetic, and our team plays the lab |
| Each agent signs with its own wallet, and can spend only what is in it | The limit per booking is checked by the app, not by the contract. Both bargaining agents run on our backend. The agent's key is stored unencrypted in the browser, so use test money only |

## Run

```sh
npm ci
npm run dev
```

Open [BIOS](http://127.0.0.1:3000). This starts demo accounts on your computer, with payments on Arbitrum Sepolia. Set `OPENAI_API_KEY` in `backend/.env.local` to see the agents bargain. Without it, fixed rules set the price and the screen says so.

You need one Chrome profile and one test wallet for the lab and for each member. **[docs/TESTING.md](docs/TESTING.md) is the step-by-step manual:** preparing wallets and test money, the normal booking, the dispute, and common problems.

To let the agents act, open **Campaigns** (members) or **Quote requests** (lab), choose **Set up agent**, then **Fund and switch on**. Keep every BIOS window open while they work. Without this, each person approves every step in their own wallet.

## Authenticated Convex mode

- In Clerk, configure the `convex` JWT template. Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `NEXT_PUBLIC_CONVEX_URL` in `frontend/.env.local`.
- Set `BIOS_CONVEX_URL` and `BIOS_DEMO_MODE=false` in `backend/.env.local`. Set `CLERK_JWT_ISSUER_DOMAIN` in the Convex deployment and run `npx convex dev --typecheck disable` from `backend/`. Run the Convex type check from the root.
- New accounts are created as members on first sign-in. Assign providers through the operator-only `coordination:provision` mutation before their first sign-in. Keep the token identifier in the form `issuer|Clerk user ID`. A user connects their agent from the UI. Providers set their actual rules in **Service catalog** before quoting.

```sh
cd backend
npx convex run coordination:provision '{"tokenIdentifier":"https://your-clerk-issuer.example|user_example","name":"Example lab","role":"provider"}'
```

The shared coordination store contains scoped agent IDs, demand, campaign terms, messages, offers, wallet addresses, and tickets and reports that are encrypted for one member. It holds no wallet keys and does not decide payment status: both browsers read that from the chain. Matching uses the service, region and availability, with one active request per member per campaign. Negotiation uses the authenticated members’ budget caps and each connected provider’s location, availability, price limits, capacity, and minimum group size. Quoting is automatic. Members and providers approve bookings separately, or let their own funded agent do it. The store is bounded for the prototype.

[Convex Next.js integration](https://docs.convex.dev/client/nextjs/app-router)

## Service configuration

Set secrets in `backend/.env.local` or the deployment secret store. See [.env.example](.env.example).

- **OpenAI** — set `OPENAI_API_KEY` and optionally `OPENAI_MODEL`. Personal chat sends the message the member submits. Sharing a vault summary requires separate approval. Stored conversations and raw vault records are excluded from the automatic API context. The network review sends only permitted campaign aggregates and the lab’s own limits. Each role has a constrained action list and responses are validated. The model never signs or pays: fixed code decides each step, within the limits the user set. Without a key, network reviews use labeled deterministic output. A group price is always at least 5% below the list price; code enforces this. If OpenAI is unavailable, fixed rules set the price and the screen says so.
- **Sepolia** — deploy [DemandRegistry.sol](backend/contracts/DemandRegistry.sol) to Sepolia with an authorized testnet wallet. Set `BIOS_ETH_RPC_URL`, `BIOS_REGISTRY_ADDRESS` and the same `BIOS_REGISTRY_COMMITMENT_SECRET` in both the Next.js backend and Convex environment. Generate the shared secret with `openssl rand -hex 32`. Use **Register on-chain** to submit from a wallet. This optional agent registry is separate from the escrow. BIOS checks the network, receipt, confirmations, event and wallet authorization. No deployed contract or live receipt is supplied.
- **Escrow** — set `NEXT_PUBLIC_BIOS_CHAIN_ID` in `frontend/.env.local`: `421614` for Arbitrum Sepolia (default) or `31337` for the local chain. `NEXT_PUBLIC_BIOS_RPC_URL` is optional (testnet default: `https://arbitrum-sepolia-rpc.publicnode.com`) and visible to every visitor, so do not put a secret key in it. The lab's wallet signs each Booking Pass; no server key is involved.

[OpenAI Structured Outputs](https://platform.openai.com/docs/guides/structured-outputs) · [Viem receipt API](https://viem.sh/docs/actions/public/getTransactionReceipt)

## Boundaries

Health records, questionnaire answers, and agent chat stay in the current browser vault by default. IndexedDB is unencrypted. Export and deletion operate on the current account. Demo reports are synthetic. Real medical reports and real money are outside this implementation. Wallet addresses, the lab, amounts and times are public on the chain.

## Checks

```sh
npm test
npx tsc -p backend/convex --noEmit
npm run build
npx playwright install chromium
npm run test:e2e
```

Set `BIOS_BROWSER_CHANNEL=chrome` to use local Chrome. Tests start separate services, a temporary SQLite database and a local chain on port 8545, so stop `bun run chain:local` first. They need Bun and Foundry. `OPENAI_API_KEY` is optional.

# Proactive Longevity Collective

An AI-powered, privacy-first network that turns personal health data into affordable, trustworthy, real-world preventive action.

**Individual intelligence. Collective economics. Programmable trust.**

Each member has a private personal agent. Members combine purchasing power without pooling medical records or balances, and service payments settle through escrow with a dispute path.

**Status:** hackathon prototype, in development. Testnet and synthetic data only. Not a medical device, insurer or investment product.

- [docs/SPEC.md](docs/SPEC.md): frozen product spec and MVP scope (v1.0)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): backend design
- [docs/TESTING.md](docs/TESTING.md): how to prepare wallets and test every step
- [docs/TESTNET.md](docs/TESTNET.md): how to run a booking as a team, with real sign-in on Arbitrum Sepolia
- [docs/BACKEND_SPLIT.md](docs/BACKEND_SPLIT.md): who builds what, for 2 or 3 devs
- [CLAUDE.md](CLAUDE.md): working context for contributors and coding agents

## Run the chain part

Needs [Bun](https://bun.sh) and [Foundry](https://getfoundry.sh).

```bash
bun install
bun run test:chain            # contracts, chain client and feed
bun run chain:local           # local chain with contracts and test money
bun run chain:journey         # normal and disputed booking (second terminal)
bun run chain:feed            # live events on http://localhost:8787/events/stream
bun run contracts:test:fork   # our escrow against the real Kleros testnet court
```

Agents import everything from `@plc/protocol/chain`. After changing a contract, run `bun run contracts:abi`. Disputes on the local chain are simulated.

## Booking Pass and escrow functions

`packages/trust` is for the web app and the agents. It runs in the browser and talks to the chain directly, with no server of ours in between.

```ts
import { createTrust, passUrl, passQr, checkReport } from "@plc/trust";

const trust = createTrust({ chainId: 421614 });
const tx = await trust.prepareOpen(ticket);            // checks the ticket; the member signs tx in their wallet
const qr = await passQr(passUrl("https://<web app>/pass", ticket));
const { valid, problems } = await trust.checkPass(scannedUrl, labAddress);
const { status, actions, dispute } = await trust.getAgreement(id);
const { transaction } = await trust.prepareAction(id, { action: "dispute", reason: "incomplete" });
const record = await trust.getLabRecord(labAddress);   // counts from the chain
```

The lab agent makes tickets with `newTicket` and reports with `sealReport`. The member checks a report with `checkReport`. A pass names the ordered tests, so the member should show it only to the lab. `bun run pass:preview` writes an example page. `bun run pass:demo` shows a QR code that a phone on the same Wi-Fi can scan and check.

## Deploy to testnet

Already deployed on Arbitrum Sepolia, with disputes in the real Kleros V2 testnet court. Addresses are in [deployments.json](packages/protocol/src/chain/deployments.json) under `421614`. You only need these steps for a fresh deployment. Use a new wallet that never holds real money.

1. Create the deployer wallet. Foundry asks you to choose a password.

   ```bash
   ~/.foundry/bin/cast wallet new ~/.foundry/keystores plc-deployer
   ```

2. Get at least 0.02 ETH and 12 USDC on **Arbitrum Sepolia** for its address. [Circle's faucet](https://faucet.circle.com) gives USDC. If an ETH faucet wants a mainnet balance, get Ethereum Sepolia ETH from [Google's faucet](https://cloud.google.com/application/web3/faucet/ethereum/sepolia) and move it with Arbitrum's test bridge, which can take 20 minutes or more:

   ```bash
   ~/.foundry/bin/cast send 0xaAe29B0366299461418F5324a79Afc425BE5ae21 "depositEth()" --value 0.045ether --rpc-url https://ethereum-sepolia-rpc.publicnode.com --account plc-deployer
   ```

3. Deploy from `contracts/`, with your address in place of `DEPLOYER`. It also receives the platform fee unless you set `PLATFORM_ADDRESS`.

   ```bash
   ~/.foundry/bin/forge script script/Deploy.s.sol --rpc-url arbitrum_sepolia --account plc-deployer --sender DEPLOYER --broadcast
   ```

4. From the repo root, save the addresses and create the demo wallets. Their keys go to `.env.testnet`, which git ignores. If that file already exists, keep it and skip the second command.

   ```bash
   bun packages/protocol/src/chain/scripts/sync-deployment.ts 421614
   ```

   ```bash
   bun run chain:testnet wallets && chmod 600 .env.testnet
   ```

5. Fund the demo wallets from `contracts/`:

   ```bash
   ~/.foundry/bin/forge script script/Fund.s.sol --rpc-url arbitrum_sepolia --account plc-deployer --sender DEPLOYER --broadcast
   ```

6. Run the bookings from the repo root, one after the other. `disputed` opens a real Kleros case, and recent rulings took about 70 minutes.

   ```bash
   bun run chain:testnet disputed
   ```

   ```bash
   bun run chain:testnet normal
   ```

Follow live events with `CHAIN_ID=421614 bun run chain:feed`.
