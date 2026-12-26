'use client';

import { useEffect, useState } from 'react';
import { useAction } from 'convex/react';
import { createWalletClient, custom, type EIP1193Provider, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { proofMessage, registryAbi, type RegistryPayload, type RegistryProof, type RegistryTarget } from '@bios/backend/registry-model';
import { confirmRegistry } from '@bios/backend/convex';
import type { Receipt } from '@bios/backend/network';
import { useUI } from './ui';

type Props = RegistryTarget & { receipt?: Receipt; demo: boolean; getToken?: () => Promise<string | null> };
const provider = () => (window as Window & { ethereum?: EIP1193Provider }).ethereum;

export function RegistryControl(props: Props) {
  if (props.demo) return <Registration {...props} confirm={async proof => { await request('registry-confirm', proof); }} />;
  return <ConnectedRegistry {...props} />;
}

function ConnectedRegistry(props: Props) {
  const action = useAction(confirmRegistry);
  return <Registration {...props} confirm={async proof => {
    const token = await props.getToken?.();
    await action(token && !token.includes('.') ? { proof, labSession: token } : { proof });
  }} />;
}

async function request(path: string, body?: unknown, getToken?: Props['getToken']) {
  const token = await getToken?.();
  const response = await fetch('/api/bios/' + path, {
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Registry unavailable.');
  return result;
}

function Registration({ kind, id, receipt, confirm, getToken }: Props & { confirm: (proof: RegistryProof) => Promise<void> }) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<'Rejected' | 'Failed'>();
  const [pending, setPending] = useState<RegistryProof>();
  const storageKey = `bios-registry/${kind}/${id}`;
  useEffect(() => {
    let active = true;
    void request('registry-config').then(result => { if (active) setEnabled(Boolean(result.registry)); }).catch(() => {});
    try { const saved = sessionStorage.getItem(storageKey); if (saved) setPending(JSON.parse(saved)); }
    catch { /* Wallet recovery is optional. */ }
    return () => { active = false; };
  }, [storageKey]);

  async function register() {
    setBusy(true);
    setFailure(undefined);
    try {
      let proof = pending;
      if (!proof || !proof.signature) {
        const ethereum = provider();
        if (!ethereum) throw new Error('Open BIOS in a browser with a Sepolia wallet.');
        const wallet = createWalletClient({ chain: sepolia, transport: custom(ethereum) });
        const [address] = await wallet.requestAddresses();
        if (!address) throw new Error('Connect a wallet first.');
        if (await wallet.getChainId() !== sepolia.id) await wallet.switchChain({ id: sepolia.id });
        const payload = await request('registry-prepare', { kind, id }, getToken) as RegistryPayload;
        const common = { abi: registryAbi, address: payload.registry.address, account: address };
        const hash = (proof?.hash as Hex | undefined) ?? (kind === 'agent'
          ? await wallet.writeContract({ ...common, functionName: 'registerAgent', args: [payload.id] })
          : await wallet.writeContract({ ...common, functionName: 'registerAgreement', args: [payload.id, payload.terms!] }));
        const recovery = { kind, id, hash, signature: '' };
        sessionStorage.setItem(storageKey, JSON.stringify(recovery));
        setPending(recovery);
        const signature = await wallet.signMessage({ account: address, message: proofMessage({ kind, id }, payload, hash) });
        proof = { kind, id, hash, signature };
        sessionStorage.setItem(storageKey, JSON.stringify(proof));
        setPending(proof);
      }
      await confirm(proof);
      sessionStorage.removeItem(storageKey);
      setPending(undefined);
      useUI.getState().notify('Sepolia registry confirmed.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Registry request failed.';
      const rejected = /reject|denied/i.test(message);
      const waiting = /pending|waiting for|second confirmation/i.test(message);
      const reverted = /transaction reverted/i.test(message);
      if (reverted) { sessionStorage.removeItem(storageKey); setPending(undefined); }
      if (rejected) setFailure('Rejected');
      else if (!waiting) setFailure('Failed');
      useUI.getState().notify(rejected ? 'Wallet request rejected.' : message.split('\n')[0].slice(0, 160), !waiting);
    } finally { setBusy(false); }
  }
  if (receipt) return <a className="inline-link" href={`https://sepolia.etherscan.io/tx/${receipt.hash}`} target="_blank" rel="noreferrer">Sepolia confirmed</a>;
  if (!enabled) return null; // optional, and nothing the member can act on
  return <div className="registry-actions"><button className="button secondary" disabled={busy} onClick={() => void register()}>
    {busy ? 'Checking…' : pending ? 'Check transaction' : kind === 'agent' ? 'Register on-chain' : 'Record on-chain'}
  </button>{(failure || pending) && <span className="badge">{failure ?? 'Pending'}</span>}</div>;
}
