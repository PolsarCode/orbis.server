import { createHmac, timingSafeEqual } from 'crypto';
import { MINUTE } from '../common/throttle';

const MAX_AGE_MS = 10 * MINUTE;

export function validTwitchSignature(
  secret: string,
  signature: string,
  id: string,
  timestamp: string,
  body: Buffer,
) {
  const age = Date.now() - Date.parse(timestamp);
  if (!secret || !(Math.abs(age) <= MAX_AGE_MS)) return false;

  const expected = Buffer.from(
    `sha256=${createHmac('sha256', secret)
      .update(id + timestamp)
      .update(body)
      .digest('hex')}`,
  );
  const received = Buffer.from(signature);
  return (
    received.length === expected.length && timingSafeEqual(received, expected)
  );
}
