// All money is integer kobo (NGN) or integer cents (USD). Pure functions: no database access, safe to unit test.
export const DEFAULT_USD_NGN_RATE = 1500; // $1 = ₦1,500 until an admin changes the rate
export const CAPACITY = { MIN: 2, MAX: 10, DEFAULT: 10 };
export const MIN_PHYSICAL_ORDER_KOBO = 2000000; // ₦20,000 estimated order value, delivery fee excluded
export const CURRENCIES = ['USD', 'NGN'];
export const BILLING = { MONTHLY: 1, QUARTERLY: 3, SEMI_ANNUAL: 6, YEARLY: 12, ONE_TIME: 0 };

export const validCapacity = (n, { min = CAPACITY.MIN, max = CAPACITY.MAX } = {}) => Number.isInteger(n) && n >= Math.max(CAPACITY.MIN, min) && n <= Math.min(CAPACITY.MAX, max);

// The ONLY place an exchange rate is applied. USD cents x (NGN per USD) = kobo, because 100 cents = $1 and 100 kobo = ₦1.
// Plans priced in NGN are already naira: the rate is never applied to them, so it can never be applied twice.
export function toKobo({ currency, officialPrice }, rate = DEFAULT_USD_NGN_RATE) {
  if (!Number.isInteger(officialPrice) || officialPrice <= 0) throw new Error('Invalid official price');
  if (currency === 'NGN') return officialPrice;
  if (currency === 'USD') { if (!(rate > 0)) throw new Error('Invalid exchange rate'); return Math.round(officialPrice * rate); }
  throw new Error('Unsupported currency');
}

// What gets stored on a room when it is created. Later catalogue or rate changes never touch this.
export function priceSnapshot(plan, rate = DEFAULT_USD_NGN_RATE, at = new Date()) {
  return { currency: plan.currency, officialPrice: plan.officialPrice, exchangeRate: plan.currency === 'USD' ? rate : null, convertedKobo: toKobo(plan, rate), priceVerified: !!plan.priceVerified, capturedAt: at };
}

// Each member pays the same share, rounded UP to a whole naira so the room can never be under-funded.
// fundingTarget is what the room actually collects (perMember x members); it may exceed the converted price by < ₦1 per member.
export function splitSubscription(totalKobo, capacity) {
  if (!validCapacity(capacity)) throw new Error('Invalid capacity');
  const perMember = Math.ceil(totalKobo / capacity / 100) * 100;
  return { perMemberKobo: perMember, fundingTargetKobo: perMember * capacity, roundingKobo: perMember * capacity - totalKobo };
}

export const feeFor = (kobo, ratePercent) => Math.round((kobo * (ratePercent || 0)) / 100); // platform fee, always shown separately from the official price

// Derived, never trusted from the client.
export function contributionStatus(c) {
  if (c.paidKobo >= c.requiredKobo && c.requiredKobo > 0) return 'FULLY_PAID';
  if (c.paidKobo > 0) return 'PARTIALLY_PAID';
  if (c.lastAttemptFailed) return 'PAYMENT_FAILED';
  if (c.refundedKobo > 0) return 'REFUNDED';
  return 'AWAITING_PAYMENT';
}
