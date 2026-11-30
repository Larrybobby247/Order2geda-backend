import crypto from 'crypto';
const base = () => process.env.PAYSTACK_BASE_URL || 'https://api.paystack.co'; // override only for tests/mocks
const h = () => ({ Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' });
export const initialize = async (email, amount, reference, callback_url) => (await fetch(base() + '/transaction/initialize', { method: 'POST', headers: h(), body: JSON.stringify({ email, amount, reference, callback_url }) })).json();
export const verify = async (reference) => (await fetch(`${base()}/transaction/verify/${encodeURIComponent(reference)}`, { headers: h() })).json();
// Paystack's `amount` is what the customer was actually charged. When the account is set to pass Paystack's fee to the customer, `amount` includes that fee and
// `requested_amount` is what WE asked for, so a strict `amount === expected` check rejects genuinely successful payments. We accept a payment when either figure equals
// the amount we requested, and always reject underpayment, a different currency, or a number that matches neither. A plain number is still accepted (older callers/tests).
export function amountMatches(expectedKobo, d) {
  if (typeof d === 'number') return d === expectedKobo; if (!d) return false;
  if (d.currency && String(d.currency).toUpperCase() !== 'NGN') return false;
  return Number(d.amount) === expectedKobo || Number(d.requested_amount) === expectedKobo;
}
export const validSignature = (raw, sig) => !!sig && crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(raw).digest('hex') === sig;
