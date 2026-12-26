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

## Booking Pass and trust API

`packages/trust` runs in the browser and in agents. `apps/trust-api` is a REST API for the web app. It holds no keys: it reads the escrow and prepares transactions that the member signs.

```bash
bun run trust:api                    # Arbitrum Sepolia, on http://127.0.0.1:4300
CHAIN_ID=31337 bun run trust:api     # local chain, after `bun run chain:local`
bun run pass:preview                 # writes booking-pass.html, an example pass
```

| Endpoint | What it does |
|---|---|
| `POST /agreements` | `{ terms, labSignature }` in, the unsigned transaction that pays into escrow out |
| `GET /agreements/:id` | Status, deadlines, what the member can do now, and the Kleros case link |
| `POST /agreements/:id/actions` | `{ "action": "accept" \| "cancel" \| "refund" }` or `{ "action": "dispute", "reason": "incomplete" }`. Returns an unsigned transaction |
| `GET /labs/:address/record` | Bookings, payments and dispute results of a lab, counted from the chain |

Do these in the browser with `@plc/trust`, not through the API, because they contain test names or results: `ticketProblems` before paying, `passUrl` and `passQr` to show the pass, `checkPass` when the lab scans it, `checkReport` when the report arrives. A pass names the ordered tests, so the member should show it only to the lab.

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
