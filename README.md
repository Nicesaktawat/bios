# Proactive Longevity Collective

An AI-powered, privacy-first network that turns personal health data into affordable, trustworthy, real-world preventive action.

**Individual intelligence. Collective economics. Programmable trust.**

Each member has a private personal agent. Members combine purchasing power without pooling medical records or balances, and service payments settle through escrow with a dispute path.

**Status:** hackathon prototype, in development. Testnet and synthetic data only. Not a medical device, insurer or investment product.

- [docs/SPEC.md](docs/SPEC.md): frozen product spec and MVP scope (v1.0)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): backend design
- [docs/BACKEND_SPLIT.md](docs/BACKEND_SPLIT.md): who builds what, for 2 or 3 devs
- [CLAUDE.md](CLAUDE.md): working context for contributors and coding agents

## Run the chain part

Needs [Bun](https://bun.sh) and [Foundry](https://getfoundry.sh).

```bash
bun install
bun test                      # contracts, chain client and feed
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
