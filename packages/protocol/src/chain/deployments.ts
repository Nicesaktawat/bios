import type { Address } from "viem";
import deployments from "./deployments.json";

export type Deployment = {
  usdc: Address;
  kleros: Address;
  platform: Address;
  treasury: Address;
  escrow: Address;
  deployBlock: number;
};

export function getDeployment(chainId: number): Deployment {
  const found = (deployments as Record<string, unknown>)[chainId];
  if (!found) throw new Error(`No contracts deployed on chain ${chainId}`);
  return found as Deployment;
}

/** Only the real court on Arbitrum Sepolia is Kleros. Everything else must be labelled "simulated". */
export const isSimulatedCourt = (chainId: number) => chainId !== 421614;
