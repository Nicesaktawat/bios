// The only place that talks to the browser wallet. BIOS never sees a private key.
import { createWalletClient, custom, isAddressEqual, type Address, type EIP1193Provider } from 'viem';
import { chains, createChainClient, waitForSuccess, type Signer, type SupportedChainId, type TxIntent } from '@plc/protocol/chain';

const configured = Number(process.env.NEXT_PUBLIC_BIOS_CHAIN_ID || 421614);
if (!(configured in chains)) throw new Error(`Unsupported NEXT_PUBLIC_BIOS_CHAIN_ID: ${configured}`);
export const chainId = configured as SupportedChainId;
/** Arbitrum's own public endpoint sometimes answers 429 (too many requests), so testnet uses another public one by default. */
const defaultRpc: Partial<Record<number, string>> = { 421614: 'https://arbitrum-sepolia-rpc.publicnode.com' };
export const rpcUrl = process.env.NEXT_PUBLIC_BIOS_RPC_URL || defaultRpc[chainId];
export const chain = chains[chainId];
export const client = createChainClient(chainId, rpcUrl);

const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

/** `expected` is the wallet this offer or booking already belongs to. */
export async function connect(expected?: string): Promise<Signer> {
  const ethereum = (window as Window & { ethereum?: EIP1193Provider }).ethereum;
  if (!ethereum) throw new Error('Open BIOS in a browser with a wallet such as MetaMask.');
  const wallet = createWalletClient({ chain, transport: custom(ethereum) });
  const [address] = await wallet.requestAddresses();
  if (!address) throw new Error('Connect a wallet first.');
  if (expected && !isAddressEqual(address, expected as Address)) throw new Error(`Switch your wallet to ${short(expected)}. It is the one used here before.`);
  if (await wallet.getChainId() !== chainId) {
    try { await wallet.switchChain({ id: chainId }); }
    catch (error) {
      if ((error as { code?: number }).code === 4001) throw error;
      await wallet.addChain({ chain });
      await wallet.switchChain({ id: chainId });
    }
  }
  return createWalletClient({ account: address, chain, transport: custom(ethereum) });
}

export async function send(signer: Signer, intent: TxIntent) {
  const hash = await signer.sendTransaction({ to: intent.to, data: intent.data, value: BigInt(intent.value) });
  return waitForSuccess(client, hash, intent.summary);
}

/** Short text for a failed wallet or contract call. */
export function walletError(error: unknown) {
  const { shortMessage, message = 'The wallet request failed.' } = (error ?? {}) as { shortMessage?: string; message?: string };
  if (/reject|denied/i.test(message)) return 'You rejected the wallet request. Nothing was sent.';
  // -32002: the wallet is locked, or already shows another request.
  for (let cause = error; cause; cause = (cause as { cause?: unknown }).cause) {
    if ((cause as { code?: unknown }).code === -32002) return 'Your wallet is busy. Open MetaMask, finish the request that is waiting there, then try again.';
  }
  const reason = message.match(/Error: (\w+)\(/)?.[1];
  return (reason ? `The contract refused this: ${reason}` : shortMessage ?? message).split('\n')[0]!.slice(0, 200);
}
