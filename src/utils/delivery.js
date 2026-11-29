// Delivery-fee sharing for PHYSICAL rooms only. Pure integer-kobo maths; shares always add up to exactly the fee.
export const DELIVERY_METHODS = ['EQUAL', 'PROPORTIONAL'];

// members: [{ id, valueKobo }]. Largest-remainder rounding, ties broken by order, so no kobo is lost or invented.
export function allocateDelivery({ method = 'EQUAL', totalKobo = 0, members = [] }) {
  if (!members.length || !(totalKobo > 0)) return members.map((m) => ({ id: m.id, valueKobo: m.valueKobo || 0, shareKobo: 0, percent: 0 }));
  const sumValue = members.reduce((s, m) => s + (m.valueKobo || 0), 0);
  const prop = method === 'PROPORTIONAL' && sumValue > 0; // nobody has a product yet -> fall back to equal
  const weights = members.map((m) => (prop ? m.valueKobo || 0 : 1)); const wSum = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map((w) => (totalKobo * w) / wSum); const floor = raw.map(Math.floor); let left = totalKobo - floor.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - floor[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) floor[order[k][1]] += 1;
  return members.map((m, i) => ({ id: m.id, valueKobo: m.valueKobo || 0, shareKobo: floor[i], percent: Math.round((weights[i] / wSum) * 1000) / 10 }));
}
