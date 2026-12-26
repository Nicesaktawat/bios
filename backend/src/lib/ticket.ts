import { generateKeyPairSync, createPrivateKey, createPublicKey, sign, type KeyObject } from 'node:crypto';
import type { NetworkView } from './network';

let demonstrationKey: KeyObject | undefined;

export function signTicket(booking: NetworkView['tickets'][number], demo: boolean) {
  const pem = process.env.BIOS_TICKET_SIGNING_KEY;
  if (!pem && !demo) throw new Error('Ticket signing is not configured.');
  const privateKey = pem
    ? createPrivateKey(pem.replaceAll('\\n', '\n'))
    : (demonstrationKey ??= generateKeyPairSync('ed25519').privateKey);
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Use an Ed25519 ticket key.');
  const payload = Buffer.from(JSON.stringify({
    type: 'bios-booking-v2', demo, id: booking.id, offer: booking.offer, service: 'metabolic-baseline',
    provider: booking.providerName, region: booking.region, window: booking.window, appointmentAt: booking.appointmentAt, priceMinorUnits: booking.price,
    currency: booking.currency, cancellation: booking.cancellation,
    memberApprovalAt: booking.approvedAt, providerApprovalAt: booking.confirmedAt, commitment: booking.registry ?? null,
  }));
  return JSON.stringify({
    algorithm: 'Ed25519', payload: payload.toString('base64url'),
    signature: sign(null, payload, privateKey).toString('base64url'),
    issuerPublicKey: createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }),
  });
}
