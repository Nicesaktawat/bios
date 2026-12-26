# How to test BIOS with a wallet

Two ways to run the journey. Start with the local chain: it is free, instant, and you cannot break anything.

| | Local chain | Arbitrum Sepolia |
|---|---|---|
| Money | Fake, already in the wallets | Test ETH and test USDC from faucets |
| Dispute | Simulated, you give the ruling | Real Kleros testnet court, takes 1 to 2 hours or more |
| Use it for | Development and practice | The demo |

**Never use a wallet that holds real money.** Make a separate browser profile for testing.

## 1. Install (once)

You need Node 22.13 or newer, [Bun](https://bun.sh) and [Foundry](https://getfoundry.sh).

```bash
npm ci
```

Create `backend/.env.local`. With an OpenAI key the agents negotiate the price. Without it, fixed rules set the price and the screen says so.

```
BIOS_DEMO_MODE=true
OPENAI_API_KEY=your key
```

## 2. Prepare three people

The journey needs two members and one lab. Each one needs their own browser session **and** their own wallet account.

1. Make three browser profiles, for example "Alex", "Jamie" and "Lab". In Chrome: profile icon → Add profile.
2. Install [MetaMask](https://metamask.io/download) in each profile.
3. Give each profile one account from the list for your chain, below.

Keep using the same profile for the same person. The key that opens a member's pass and report is stored in that profile and cannot be copied to another one.

## 3A. Local chain

Start the chain and leave it running:

```bash
bun run chain:local
```

Create `frontend/.env.local`:

```
NEXT_PUBLIC_BIOS_CHAIN_ID=31337
NEXT_PUBLIC_BIOS_RPC_URL=http://127.0.0.1:8545
```

In a second terminal, start the app:

```bash
npm run dev
```

Add the network in MetaMask: name `BIOS local`, RPC URL `http://127.0.0.1:8545`, chain ID `31337`, currency `ETH`.

Then import one account per profile (MetaMask → Add account → Import private key). These are Foundry's public test accounts, known to everyone, so use them only here. This prints the lab's private key:

```bash
~/.foundry/bin/cast wallet private-key "test test test test test test test test test test test junk" 1
```

Change the last number for the others:

| Profile | Number | Address | Starts with |
|---|---|---|---|
| Lab | 1 | `0x70997970C51812dc3A010C7d01b50e0d17dc79C8` | Test ETH |
| Alex | 2 | `0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC` | Test ETH, 100 test USDC |
| Jamie | 3 | `0x90F79bf6EB2c4f870365E785982E1f101E93b906` | Test ETH, 100 test USDC |

Go to step 4.

## 3B. Arbitrum Sepolia

Remove `frontend/.env.local`, or set `NEXT_PUBLIC_BIOS_CHAIN_ID=421614`, then restart `npm run dev`. The contracts are already deployed. BIOS adds the network to MetaMask when you first connect.

**Wallets.** Either:

- Use the team's demo wallets. Ask the owner of `.env.testnet` for one key each, over a private channel. Lab = `LAB_KEY`, Alex = `MEMBER_1_KEY`, Jamie = `MEMBER_2_KEY`. Do not commit or post these keys.
- Or create a new account in each MetaMask and fund it as below.

**Money each account needs for one run:**

| Profile | Test ETH (gas) | Test USDC |
|---|---|---|
| Lab | 0.001 | 0 |
| Alex, Jamie | 0.001 | 1.5 |
| The member who opens a dispute | 0.0015 more | – |

- **Test USDC:** [Circle's faucet](https://faucet.circle.com), choose **Arbitrum Sepolia**.
- **Test ETH:** search for an "Arbitrum Sepolia faucet". If it asks for a mainnet balance, use the bridge steps in the [README](../README.md#deploy-to-testnet).
- To see USDC in MetaMask, import the token `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d`.

All prices are in USDC. They are small demo prices, because faucets give little test USDC.

## 4. The normal journey

Open <http://127.0.0.1:3000> in each profile. Click the name at the bottom left to choose who you are: **Alex Morgan**, **Jamie Rivera** or **Mitra Diagnostics** (the lab). Click **Connect to network** once in each.

| # | Who | Do this | Wallet asks for |
|---|---|---|---|
| 1 | Alex, then Jamie | Campaigns → **Join campaign**. Same location, availability and a budget of 1.50 USDC | – |
| 2 | Lab | Quote requests. Wait for "Group price ready", then **Publish offer** | 1 transaction |
| 3 | Alex, then Jamie | Campaigns → **Review** → **Reserve and approve** | Up to 3: allow, deposit, reserve |
| 4 | Lab | **Review bookings** → **Close group and sign tickets** | 1 transaction, then 1 signature per member |
| 5 | Alex | Bookings → **Pay into escrow** | 1 transaction |
| 6 | Alex | **View pass** to show the QR code | – |
| 7 | Lab | Fulfillment → **Scan pass**. With no camera, open Alex's **Pass link** in the lab's profile. Then **Start service** | 1 transaction |
| 8 | Lab | **Send report**, all 5 tests | 1 transaction |
| 9 | Alex | **Check and save report**, then **Confirm delivery** | 1 transaction |

**Expected:** Alex sees "Lab paid". The lab's wallet gets 95% of the price and the platform gets 5%. The report is in Alex's Health Vault.

## 5. The dispute

Use Jamie's booking. Do steps 5 to 7 as Jamie, then:

1. **Lab:** Send report → choose **Demo: leave out LDL**.
2. **Jamie:** Check and save report. It says "4 of 5 tests delivered. Missing: LDL."
3. **Jamie:** Report issue → Send report. The lab can reply under Service issues.
4. **Jamie:** **Open Kleros dispute** (on the local chain, **Open simulated court dispute**). Read what becomes public, then confirm. This costs 0.00081 test ETH.

**On Arbitrum Sepolia** the booking links to the real Kleros case. Jurors usually need more than an hour, so open it well before a demo.

**On the local chain** you are the judge. For the first dispute since the chain started, this refunds the member:

```bash
~/.foundry/bin/cast send 0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512 "giveRuling(uint256,uint256)" 0 1 --rpc-url http://127.0.0.1:8545 --unlocked --from 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
```

The two numbers are the dispute (0, then 1, 2…) and the ruling: 1 refunds the member, 2 pays the lab, 3 splits.

## 6. Start again

Stop `npm run dev`, then delete the demo database:

```bash
rm -r backend/.data
```

Always do this after restarting the local chain, because old bookings point to contracts that no longer exist. In MetaMask, also clear the old history: Settings → Advanced → **Clear activity tab data**.

## If something goes wrong

| You see | Do this |
|---|---|
| "Switch your wallet to 0x…" | Choose that account in MetaMask. It is the one this booking belongs to |
| "This wallet needs … more" | Get test USDC, step 3B |
| "Another member already used this wallet" | Two members share one account. Use a different one |
| "This was encrypted for another browser" | Open BIOS in the profile that approved the offer |
| "The offer on chain does not match" | The app and the database use different chains, or the local chain was restarted. Do step 6 |
| "Set by fixed rules" | OpenAI did not answer. Check `OPENAI_API_KEY`, then restart `npm run dev` |
| "No group discount yet" | No lab can go at least 5% below its list price for this group. Raise the budgets, or lower the lab's minimum in Service Catalog |
| "Your wallet is busy" | Open MetaMask and finish the request that is waiting there |
| "Demo mode is disabled" | Set `BIOS_DEMO_MODE=true` in `backend/.env.local` |
| Wallet nonce or pending error, local chain | Clear activity tab data in MetaMask |
| You rejected a popup | Click the same button again. It continues and does not pay twice |

Money reserved for a group that failed, or never paid into escrow in time, comes back with Campaigns → Show balance → **Reclaim unused**.

## Automated tests

No MetaMask needed. The browser test starts its own local chain, so stop `bun run chain:local` first. It uses the OpenAI key from step 1 if there is one.

```bash
npm test
```

```bash
npm run test:chain
```

```bash
npx playwright install chromium
```

```bash
npm run test:e2e
```
