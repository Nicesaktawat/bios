// Encrypts a ticket or lab report in the lab's browser so that only one member's browser can read it.
// The coordination store passes the result along but cannot open it.
const curve = { name: 'ECDH', namedCurve: 'P-256' } as const;
const PUBLIC_KEY_BYTES = 65;
const IV_BYTES = 12;

const toBase64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const fromBase64Url = (text: string) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));

export const newKeyPair = () => crypto.subtle.generateKey(curve, false, ['deriveBits']);
export const publicKeyOf = async (pair: CryptoKeyPair) => toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));

async function sharedKey(privateKey: CryptoKey, otherPublic: Uint8Array<ArrayBuffer>, sender: Uint8Array<ArrayBuffer>) {
  const other = await crypto.subtle.importKey('raw', otherPublic, curve, false, []);
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: other }, privateKey, 256);
  const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: sender, info: new TextEncoder().encode('bios-envelope-v1') },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function seal(publicKey: string, text: string) {
  const once = await newKeyPair();
  const sender = new Uint8Array(await crypto.subtle.exportKey('raw', once.publicKey));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await sharedKey(once.privateKey, fromBase64Url(publicKey), sender);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)));
  return toBase64Url(new Uint8Array([...sender, ...iv, ...body]));
}

export async function unseal(pair: CryptoKeyPair, sealed: string) {
  try {
    const bytes = fromBase64Url(sealed);
    const sender = bytes.slice(0, PUBLIC_KEY_BYTES);
    const iv = bytes.slice(PUBLIC_KEY_BYTES, PUBLIC_KEY_BYTES + IV_BYTES);
    const key = await sharedKey(pair.privateKey, sender, sender);
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, bytes.slice(PUBLIC_KEY_BYTES + IV_BYTES)));
  } catch {
    throw new Error('This was encrypted for another browser. Open BIOS in the browser you used to approve the offer.');
  }
}
