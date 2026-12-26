import { createHmac } from 'node:crypto';
import { createPublicClient, http, isAddress, parseEventLogs, verifyMessage, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { proofMessage, registryAbi, type RegistryConfig, type RegistryPayload, type RegistryProof, type RegistryTarget } from './registry-model';
import type { NetworkState, NetworkView, Receipt } from './network';

export function registryConfiguration(): RegistryConfig | null {
  const address = process.env.BIOS_REGISTRY_ADDRESS;
  if (!process.env.BIOS_ETH_RPC_URL || !address || !isAddress(address) || (process.env.BIOS_REGISTRY_COMMITMENT_SECRET?.length ?? 0) < 32) return null;
  return { address, chainId: sepolia.id };
}

export function registryPayload(target: RegistryTarget, network: NetworkView, registry: RegistryConfig, secret = process.env.BIOS_REGISTRY_COMMITMENT_SECRET): RegistryPayload {
  if (!secret || secret.length < 32) throw new Error('Registry commitment secret is unavailable.');
  const digest = (value: string): Hex => `0x${createHmac('sha256', secret).update(value).digest('hex')}`;
  const id = digest(`bios-v2/${target.kind}/${target.id}`);
  if (target.kind === 'agent') {
    if (network.agent?.id !== target.id || !network.agent.active) throw new Error('Agent unavailable.');
    return { id, registry };
  }
  const booking = network.tickets.find(item => item.id === target.id);
  if (!booking) throw new Error('Booking unavailable.');
  const terms = digest(JSON.stringify([
    booking.id, booking.offer, booking.campaign, booking.providerName, booking.region, booking.window,
    booking.price, booking.currency, booking.cancellation, booking.appointmentAt, booking.approvedAt, booking.confirmedAt,
  ]));
  return { id, terms, registry };
}

export async function verifyRegistry(payload: RegistryPayload, proof: RegistryProof): Promise<Receipt> {
  const client = createPublicClient({ chain: sepolia, transport: http(process.env.BIOS_ETH_RPC_URL, { timeout: 8000, retryCount: 0 }) });
  if (await client.getChainId() !== payload.registry.chainId) throw new Error('RPC is not connected to Sepolia.');
  let receipt;
  try { receipt = await client.getTransactionReceipt({ hash: proof.hash as Hex }); }
  catch { throw new Error('Transaction pending or unavailable. Try checking again.'); }
  if (receipt.status !== 'success') throw new Error('The testnet transaction reverted.');
  if (await client.getBlockNumber() < receipt.blockNumber + 1n) throw new Error('Waiting for a second confirmation.');
  const logs = receipt.logs.filter(log => log.address.toLowerCase() === payload.registry.address.toLowerCase());
  if (!await verifyMessage({ address: receipt.from, message: proofMessage(proof, payload, proof.hash), signature: proof.signature as Hex })) {
    throw new Error('Use the wallet that submitted this transaction.');
  }
  const valid = proof.kind === 'agent'
    ? parseEventLogs({ abi: registryAbi, logs, eventName: 'AgentRegistered' }).some(log =>
      log.args.id === payload.id && log.args.owner.toLowerCase() === receipt.from.toLowerCase())
    : parseEventLogs({ abi: registryAbi, logs, eventName: 'AgreementRegistered' }).some(log =>
      log.args.id === payload.id && log.args.terms === payload.terms && log.args.owner.toLowerCase() === receipt.from.toLowerCase());
  if (!valid) throw new Error('Transaction does not match this registry record.');
  return { hash: proof.hash.toLowerCase(), chainId: payload.registry.chainId, registry: payload.registry.address, block: String(receipt.blockNumber) };
}

export function storeRegistry(state: NetworkState, owner: string, proof: Pick<RegistryProof, 'kind' | 'id'>, record: Receipt) {
  const recordOwner = proof.kind === 'agent'
    ? state.agents.find(item => item.id === proof.id && item.owner === owner && item.active)
    : state.tickets.find(item => item.id === proof.id && [item.member, item.provider].includes(owner));
  if (!recordOwner) throw new Error('Registry record unavailable.');
  if (recordOwner.registry && recordOwner.registry.hash !== record.hash) throw new Error('Registry record already confirmed.');
  recordOwner.registry = record;
}
