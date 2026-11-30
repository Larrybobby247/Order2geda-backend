// Delivery-fee sharing: PHYSICAL shopping rooms only. Subscription rooms never have a delivery fee.
import { Room, Order, Product, User, ShippingInvoice, Message } from '../models/index.js';
import { allocateDelivery } from '../utils/delivery.js';
import { notify } from './notify.js';
import { audit } from './audit.js';
import { httpError } from '../utils/httpError.js';
const money = (k) => '₦' + (k / 100).toLocaleString('en-NG');
const isStaff = (room, u) => u.role === 'ADMIN' || (!!room.assignedModerator && room.assignedModerator.equals(u._id));
export const feeOf = (d = {}) => (d.feeStatus === 'CONFIRMED' ? d.confirmedFee : d.estimatedFee) || 0;

// Who shares the fee: while ordering is open, every member who currently has items (paid or not); once it has closed, only confirmed (paid) buyers.
// If nobody has added items yet, all members are used so the first estimate is still meaningful.
export async function deliveryOverview(room) {
  if (room.roomType === 'SUBSCRIPTION') throw httpError(409, 'Delivery fees only apply to shopping rooms.');
  const d = room.delivery || {}; const closed = room.status !== 'OPEN'; let rows;
  if (closed) rows = await Order.aggregate([{ $match: { room: room._id, paymentStatus: 'PAID', orderStatus: { $ne: 'CANCELLED' }, refundStatus: { $nin: ['DUE', 'COMPLETED'] } } }, { $group: { _id: '$customer', v: { $sum: '$productSubtotal' } } }]);
  else rows = await Product.aggregate([{ $match: { room: room._id, status: 'ACTIVE', verificationStatus: { $ne: 'UNAVAILABLE' } } }, { $group: { _id: '$customer', v: { $sum: { $multiply: ['$price', '$quantity'] } } } }]);
  let list = rows.map((r) => ({ id: String(r._id), valueKobo: r.v })); if (!list.length && !closed) list = room.participants.map((p) => ({ id: String(p), valueKobo: 0 }));
  const [users, invs] = await Promise.all([User.find({ _id: { $in: list.map((m) => m.id) } }).select('fullName').lean(), ShippingInvoice.find({ room: room._id, status: { $in: ['PUBLISHED', 'PAID'] } }).lean()]);
  const total = feeOf(d); const alloc = allocateDelivery({ method: d.method || 'EQUAL', totalKobo: total, members: list });
  return { configured: !!d.method, method: d.method || 'EQUAL', feeStatus: d.feeStatus || 'ESTIMATED', totalFeeKobo: total, estimatedFeeKobo: d.estimatedFee || 0, confirmedFeeKobo: d.confirmedFee ?? null, basis: closed ? 'CONFIRMED_BUYERS' : 'CURRENT_ITEMS',
    memberCount: list.length, totalValueKobo: list.reduce((s, m) => s + m.valueKobo, 0), updatedAt: d.updatedAt, verified: !!d.verifiedAt, verifiedAt: d.verifiedAt,
    members: alloc.map((a) => { const inv = invs.find((i) => String(i.customer) === a.id); return { userId: a.id, fullName: users.find((u) => String(u._id) === a.id)?.fullName || 'Member', orderValueKobo: a.valueKobo, percent: a.percent, shareKobo: a.shareKobo,
      status: inv || d.feeStatus === 'CONFIRMED' ? 'CONFIRMED' : 'ESTIMATED', invoice: inv ? { _id: inv._id, status: inv.status, amountKobo: inv.amount } : null }; }) };
}

const sharesOf = (ov) => Object.fromEntries(ov.members.map((m) => [m.userId, m.shareKobo]));
async function notifyChanges(room, before, after, { email }) {
  const b = before || {}; let n = 0;
  for (const m of after.members) { const old = b[m.userId]; if (old === undefined || Math.abs(old - m.shareKobo) < 100) continue; n++;
    notify(m.userId, 'delivery', 'Your delivery share changed', `${room.name}: ${money(old)} → ${money(m.shareKobo)} (${after.feeStatus.toLowerCase()}).`, { kind: 'Room', id: room._id }, undefined, email ? undefined : false); }
  return n;
}

// ONLY the room's assigned moderator or an admin sets delivery settings (the room creator cannot). confirm=true records the ACTUAL shipping cost.
// A moderator's change clears any admin verification; an admin's own change counts as verified.
export async function updateDelivery(room, actor, { feeKobo, method, confirm }, io) {
  if (room.roomType === 'SUBSCRIPTION') throw httpError(409, 'Delivery fees only apply to shopping rooms.');
  if (!isStaff(room, actor)) throw httpError(403, 'Only the room moderator (or an admin) can change delivery settings.');
  if (room.status === 'CANCELLED') throw httpError(409, 'This room was cancelled.');
  const d = room.delivery || {}; const invoiced = await ShippingInvoice.exists({ room: room._id, status: { $in: ['PUBLISHED', 'PAID'] } });
  if (invoiced && method && method !== d.method) throw httpError(409, 'The sharing method cannot change after invoices are published.');
  if (feeKobo !== undefined && !confirm && d.feeStatus === 'CONFIRMED') throw httpError(409, 'The fee is already confirmed. Submit the new confirmed amount instead.');
  const before = await deliveryOverview(room); const set = { 'delivery.updatedBy': actor._id, 'delivery.updatedAt': new Date() }; const admin = actor.role === 'ADMIN';
  if (admin) { set['delivery.verifiedBy'] = actor._id; set['delivery.verifiedAt'] = new Date(); }
  if (method) set['delivery.method'] = method; else if (!d.method) set['delivery.method'] = 'EQUAL';
  if (feeKobo !== undefined) { if (confirm) { set['delivery.confirmedFee'] = feeKobo; set['delivery.feeStatus'] = 'CONFIRMED'; } else { set['delivery.estimatedFee'] = feeKobo; set['delivery.feeStatus'] = 'ESTIMATED'; } }
  const upd = await Room.findByIdAndUpdate(room._id, admin ? { $set: set } : { $set: set, $unset: { 'delivery.verifiedBy': 1, 'delivery.verifiedAt': 1 } }, { new: true }); const after = await deliveryOverview(upd);
  await Room.updateOne({ _id: room._id }, { $set: { 'delivery.lastShares': sharesOf(after) } });
  await audit(actor, 'DELIVERY_UPDATED', 'Room', room._id, { fee: before.totalFeeKobo, status: before.feeStatus, method: before.method }, { fee: after.totalFeeKobo, status: after.feeStatus, method: after.method });
  const changed = await notifyChanges(room, room.delivery?.lastShares || sharesOf(before), after, { email: true });
  const m = await Message.create({ room: room._id, content: `Delivery fee ${after.feeStatus === 'CONFIRMED' ? 'confirmed' : 'estimated'}: ${money(after.totalFeeKobo)}, shared ${after.method === 'EQUAL' ? 'equally' : 'by order value'}.`, messageType: 'SYSTEM' });
  io?.to(`room:${room._id}`).emit('message:new', m); io?.to(`room:${room._id}`).emit('room:delivery-updated', { roomId: room._id });
  return { overview: after, notified: changed };
}

// Members add/remove/edit items or pay: recompute shares and tell only the people whose share moved. In-app only (no email) and debounced so a burst of edits sends one notice.
const timers = new Map();
export function queueDeliveryRecalc(roomId, delay = 4000) {
  const k = String(roomId); clearTimeout(timers.get(k));
  timers.set(k, setTimeout(async () => { timers.delete(k); try {
    const room = await Room.findById(roomId); if (!room || room.roomType === 'SUBSCRIPTION' || !room.delivery?.method || !feeOf(room.delivery)) return;
    const after = await deliveryOverview(room); const prev = room.delivery.lastShares; await Room.updateOne({ _id: roomId }, { $set: { 'delivery.lastShares': sharesOf(after) } });
    if (prev) await notifyChanges(room, prev, after, { email: false });
  } catch (e) { console.error('delivery recalc', e.message); } }, delay).unref?.());
}

// Admin check: confirms the moderator's delivery fee/method look right. Any later change by the moderator clears it.
export async function verifyDelivery(room, admin, io) {
  if (room.roomType === 'SUBSCRIPTION') throw httpError(409, 'Delivery fees only apply to shopping rooms.');
  if (!room.delivery?.method || !feeOf(room.delivery)) throw httpError(409, 'The moderator has not set a delivery fee yet.');
  await Room.updateOne({ _id: room._id }, { $set: { 'delivery.verifiedBy': admin._id, 'delivery.verifiedAt': new Date() } });
  await audit(admin, 'DELIVERY_VERIFIED', 'Room', room._id, null, { fee: feeOf(room.delivery), status: room.delivery.feeStatus, method: room.delivery.method });
  if (room.assignedModerator) notify(room.assignedModerator, 'room', 'Delivery fee verified', `${room.name}: an admin verified the delivery fee (${money(feeOf(room.delivery))}).`, { kind: 'Room', id: room._id }, io, false);
  io?.to(`room:${room._id}`).emit('room:delivery-updated', { roomId: room._id }); return true;
}
