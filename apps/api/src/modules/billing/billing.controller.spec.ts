import crypto from 'node:crypto';
import { verifyStripeSignature } from './billing.controller';

describe('verifyStripeSignature', () => {
  const secret = 'whsec_test_secret_12345';
  const payload = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });

  function sign(body: string, timestamp: number, signingSecret = secret): string {
    const sig = crypto
      .createHmac('sha256', signingSecret)
      .update(`${timestamp}.${body}`)
      .digest('hex');
    return `t=${timestamp},v1=${sig}`;
  }

  it('accepts a valid recent signature', () => {
    const now = Math.floor(Date.now() / 1000);
    expect(verifyStripeSignature(payload, sign(payload, now), secret)).toBe(true);
  });

  it('rejects a tampered payload', () => {
    const now = Math.floor(Date.now() / 1000);
    const header = sign(payload, now);
    expect(verifyStripeSignature(payload + ' ', header, secret)).toBe(false);
  });

  it('rejects an expired timestamp', () => {
    const oldTs = Math.floor(Date.now() / 1000) - 600;
    expect(verifyStripeSignature(payload, sign(payload, oldTs), secret, 300)).toBe(false);
  });

  it('rejects missing headers or wrong secrets', () => {
    const now = Math.floor(Date.now() / 1000);
    expect(verifyStripeSignature(payload, undefined, secret)).toBe(false);
    expect(verifyStripeSignature(payload, sign(payload, now, 'wrong'), secret)).toBe(false);
  });
});
