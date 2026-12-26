import { createPublicKey, verify } from 'crypto';

const ED25519_PREFIX = '302a300506032b6570032100';

export function validDiscordSignature(
  publicKey: string,
  signature: string,
  timestamp: string,
  body: Buffer,
) {
  if (!/^[\da-f]{64}$/i.test(publicKey)) return false;
  if (!/^[\da-f]{128}$/i.test(signature)) return false;

  return verify(
    null,
    Buffer.concat([Buffer.from(timestamp), body]),
    createPublicKey({
      key: Buffer.from(ED25519_PREFIX + publicKey, 'hex'),
      format: 'der',
      type: 'spki',
    }),
    Buffer.from(signature, 'hex'),
  );
}
