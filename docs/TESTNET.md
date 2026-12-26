# Run BIOS as a team on testnet

How to run one booking with real sign-in (Clerk), the shared database (Convex) and MetaMask on Arbitrum Sepolia. For the click-by-click steps, and for running everything alone in demo mode, see [TESTING.md](TESTING.md).

Test money and synthetic data only. Never use a wallet that holds real funds.

## Before you start

- **Pull the latest `main`.** Everyone must use the same contract addresses, from [deployments.json](../packages/protocol/src/chain/deployments.json) under `421614`. Offers published on older contracts will not match.
- **Restart `npm run dev`** after pulling or changing an env file.
- **The Convex data is shared.** Everyone signed in sees the same campaigns. Do not test against it with the local chain (`31337`), because nobody else can use those offers.

## 1. Env files

Ask a teammate for the Convex URL and the Clerk publishable key. Neither is a secret, but the OpenAI key is.

`frontend/.env.local`:

```
NEXT_PUBLIC_BIOS_CHAIN_ID=421614
NEXT_PUBLIC_CONVEX_URL=<Convex URL>
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=<Clerk publishable key>
```

Remove `NEXT_PUBLIC_BIOS_RPC_URL` if it points to `http://127.0.0.1:8545`. That is the local chain.

`backend/.env.local`:

```
BIOS_DEMO_MODE=false
BIOS_CONVEX_URL=<Convex URL>
OPENAI_API_KEY=<your key>
```

Agents negotiate the group price inside Convex, so the Convex deployment needs its own `OPENAI_API_KEY` and `CLERK_JWT_ISSUER_DOMAIN`. Only someone with access to the Convex project can set them.

## 2. Accounts

Each person needs their own Chrome profile, BIOS login and wallet.

- **Members:** open <http://127.0.0.1:3000>, click **Sign in**, then **Sign up**. A new account always becomes a member.
- **Clinic:** use the existing BIOS Demo Clinic login. A new clinic must be registered **before its first sign-in**, or it becomes a member. Someone with Convex access runs this from `backend/`, with the user ID from the Clerk dashboard:

  ```bash
  npx convex run coordination:provision '{"tokenIdentifier":"https://YOUR_CLERK_ISSUER|user_ID","name":"Example lab","role":"provider"}'
  ```

- **Same person, same profile:** the key that opens a member's pass and report is stored in that browser. It cannot be moved.

## 3. Wallets and test money

Use the network with chain ID `421614`. MetaMask may show it under a name that includes "Mainnet". Go by the ID: `42161` is the real Arbitrum network, with real money.

Amounts and faucets are in [TESTING.md, step 3B](TESTING.md#3b-arbitrum-sepolia).

## 4. Run it

Follow the [normal journey](TESTING.md#4-the-normal-journey) and [the dispute](TESTING.md#5-the-dispute). These points matter most when several people take part:

1. Both members join with the **same location and availability**, or they land in different campaigns.
2. Nobody can reserve until the clinic clicks **Publish offer**. Until then members see "Waiting for the lab to publish".
3. The group needs two new reservations, from two different wallets.
4. Open a Kleros dispute at least two hours before a demo. The ruling comes from real testnet jurors, so we cannot choose it or speed it up.

## Common problems

| You see | Why, and what to do |
|---|---|
| "Demo mode is disabled" | The frontend has no Convex and Clerk values. Set both, then restart |
| "Configuration incomplete" | Only one of those two values is set |
| "Sign in to BIOS" again after signing in | Clerk's `convex` JWT template or Convex's `CLERK_JWT_ISSUER_DOMAIN` is wrong |
| "Couldn't find your account" | You are on the sign-in form. Click **Sign up** first |
| "Open BIOS in a browser with a wallet such as MetaMask" | This Chrome profile has no MetaMask, or it cannot access the page |
| "Agreement confirmed", but you have no booking | Known display issue. It appears when anyone in the campaign has a confirmed booking. Read the line under the clinic's name instead |
| Stuck at "Dealing" | Check `OPENAI_API_KEY` in the Convex deployment |
| "Invalid network command" | The Convex backend is older than your code. Deploy the latest one |

## Redeploying the contracts

Follow the steps in the [README](../README.md#deploy-to-testnet), and keep these in mind:

- **Redeploy whenever `contracts/src` changes.** Merging a contract fix does not change the live contracts.
- **Do it between bookings.** Offers, reservations and bookings stay on the old contracts.
- **Every run rewrites `contracts/deployments/421614.json`**, even a dry run or a wrong password. Run `sync-deployment.ts` only after you see `ONCHAIN EXECUTION COMPLETE & SUCCESSFUL`.
- **Merge the new `deployments.json` at once**, and tell everyone to pull.
- **Save the deployer password.** It cannot be recovered. A new wallet can deploy instead, but it also becomes the platform fee wallet unless you set `PLATFORM_ADDRESS`.
