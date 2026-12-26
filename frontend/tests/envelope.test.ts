import { expect, test } from 'vitest';
import { newKeyPair, publicKeyOf, seal, unseal } from '../src/lib/envelope';

test('only the member the envelope was made for can open it', async () => {
  const [member, other] = await Promise.all([newKeyPair(), newKeyPair()]);
  const key = await publicKeyOf(member);
  expect(key).toMatch(/^[\w-]{87}$/); // the format the coordination store accepts
  const text = 'Synthetic report · LDL 104';
  const sealed = await seal(key, text);
  expect(sealed).toMatch(/^[\w-]+$/);
  expect(await unseal(member, sealed)).toBe(text);
  await expect(unseal(other, sealed)).rejects.toThrow('another browser');
  await expect(unseal(member, sealed.slice(0, -2) + 'AA')).rejects.toThrow('another browser');
  expect(await seal(key, text)).not.toBe(sealed);
});
