import { Order, Room, Payment } from '../models/index.js';
import { markPaid } from './orderService.js';
import { markSubscriptionFailed } from './subscriptionService.js';
import * as paystack from './paystack.js';
import { releasePending } from './orderService.js';
import { notify } from './notify.js';
import { GRACE_MIN } from '../utils/capacity.js';
// Cancels unpaid orders left behind in rooms that already closed (their payment window and grace period ended). Safe to run on every instance.
export async function sweepExpired() {
  const stale = await Order.find({ paymentStatus: 'UNPAID', orderStatus: { $ne: 'CANCELLED' }, reservedUntil: { $lte: new Date(Date.now() - GRACE_MIN * 60000) } }).limit(200);
  for (const o of stale) {
    const room = await Room.findById(o.room).select('status name'); if (!room || room.status === 'OPEN') continue;
    if (await releasePending(o._id, 'The room filled up before this order was paid.', true)) notify(o.customer, 'room', 'Room filled up before you paid', `${room.name} filled up, so your unpaid items were removed.`, { kind: 'Room', id: o.room }, undefined, { template: 'roomFilled', data: { room: room.name, path: '/app/discover' } });
  }
}

// Transaction reconciliation: payments still PENDING after 5 minutes are re-checked with Paystack. A missed webhook can never leave a paid member unpaid.
// markPaid is idempotent, so running this on every instance is safe. A gateway-reported failure is recorded only for subscription payments.
export async function reconcilePayments(io) {
  const out = { checked: 0, confirmed: 0, failed: 0 }; if (!process.env.PAYSTACK_SECRET_KEY) return out;
  const stale = await Payment.find({ status: 'PENDING', createdAt: { $lt: new Date(Date.now() - 5 * 60000), $gt: new Date(Date.now() - 3 * 864e5) } }).limit(100);
  for (const p of stale) { out.checked++; try {
    const v = await paystack.verify(p.providerReference); const st = v?.data?.status;
    if (st === 'success') { await markPaid(p.providerReference, v.data.amount, io); out.confirmed++; }
    else if (p.kind === 'SUBSCRIPTION' && ['failed', 'reversed'].includes(st)) { if (await markSubscriptionFailed(p.providerReference)) out.failed++; }
  } catch (e) { console.error('reconcile', p.providerReference, e.message); } }
  return out;
}
