import { expect, test } from 'vitest';
import { ResourceUnavailableRpcError, UserRejectedRequestError } from 'viem';
import { walletError } from '../src/lib/wallet';

test('wallet errors say what to do', () => {
  const pending = Object.assign(new Error('Request of type wallet_requestPermissions already pending'), { code: -32002 });
  for (const error of [pending, new ResourceUnavailableRpcError(pending), new Error('outer', { cause: pending })]) expect(walletError(error)).toContain('Open MetaMask, finish the request');
  expect(walletError(new UserRejectedRequestError(new Error('User rejected the request.')))).toBe('You rejected the wallet request. This step was not sent.');
  expect(walletError(new Error('Something else'))).toBe('Something else');
});
