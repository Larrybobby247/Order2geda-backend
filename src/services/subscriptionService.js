// Digital subscription rooms: members fund one plan together. Money flows through the SAME Payment model, Paystack service,
// verify endpoint and webhook as shopping payments (Payment.kind = 'SUBSCRIPTION'); only the bookkeeping differs.
import mongoose from 'mongoose';
import crypto from 'crypto';
import { Room, Message, Payment, SubscriptionContribution as Contribution, User } from '../models/index.js';
import { notify } from './notify.js';
import { getSetting } from './settings.js';
import { resolvePlan } from './catalog.js';
import { audit } from './audit.js';
import { httpError } from '../utils/httpError.js';
import { feeFor, contributionStatus } from '../utils/pricing.js';
import * as paystack from './paystack.js';
const MIN_INSTALMENT = 10000; // ₦100: a member may pay their share in parts, but not in crumbs
const sys = async (roomId, content, io) => { const m = await Message.create({ room: roomId, content, messageType: 'SYSTEM' }); io?.to(`room:${roomId}`).emit('message:new', m); return m; };
const admins = () => User.find({ role: 'ADMIN', accountStatus: 'ACTIVE' }).select('_id').lean();

// Fields spread into Room.create for a subscription room. Every number comes from the catalogue, never from the request.
export async function subscriptionRoomFields(d) {
  const { plan, product, category, snap, split } = await resolvePlan(d.planId, d.capacity); const feeRate = Number(await getSetting('subscriptionFeePercent')) || 0;
  return { roomType: 'SUBSCRIPTION', name: d.name?.trim() || `${product.name} ${plan.name.replace(new RegExp(`^${product.name}\\s*`, 'i'), '')} group`.replace(/\s+/g, ' ').trim(), description: d.description, shoppingPlatform: product.name, category: category.name,
    catalogCategory: category.slug, catalogProduct: product._id, catalogPlan: plan._id, capacity: d.capacity, targetAmount: split.fundingTargetKobo, bufferPercentage: 0, closingThreshold: split.fundingTargetKobo,
    subscription: { productName: product.name, planName: plan.name, categoryName: category.name, icon: product.icon, billingPeriod: plan.billingPeriod, durationMonths: plan.durationMonths, sharingNotes: plan.sharingNotes,
      price: { currency: snap.currency, officialPrice: snap.officialPrice, exchangeRate: snap.exchangeRate, convertedKobo: snap.convertedKobo, priceVerified: snap.priceVerified, capturedAt: snap.capturedAt },
      totalKobo: snap.convertedKobo, perMemberKobo: split.perMemberKobo, fundingTargetKobo: split.fundingTargetKobo, feeRate, purchaseStatus: 'AWAITING_FUNDING' } };
}

const syncStatus = async (id, session) => { const c = await Contribution.findById(id).session(session || null); if (c) await Contribution.updateOne({ _id: id }, { status: contributionStatus(c) }, session ? { session } : {}); return c; };

// Funding progress + every member's status. Totals are summed from verified contributions, not trusted from a counter.
export async function fundingSummary(room, userId) {
  const s = room.subscription; const [contribs, users, pending] = await Promise.all([Contribution.find({ room: room._id }).lean(), User.find({ _id: { $in: room.participants } }).select('fullName profileImage').lean(),
    userId ? Payment.exists({ room: room._id, customer: userId, kind: 'SUBSCRIPTION', status: 'PENDING', createdAt: { $gt: new Date(Date.now() - 30 * 60000) } }) : null]);
  const by = new Map(contribs.map((c) => [String(c.member), c]));
  const members = users.map((u) => { const c = by.get(String(u._id)); const paid = c?.paidKobo || 0; return { id: u._id, fullName: u.fullName, profileImage: u.profileImage, isCreator: room.creator.equals(u._id), requiredKobo: s.perMemberKobo, paidKobo: paid, remainingKobo: Math.max(0, s.perMemberKobo - paid), status: c ? contributionStatus(c) : 'AWAITING_PAYMENT', refundDue: !!c?.refundDue }; });
  const raised = contribs.reduce((a, c) => a + (c.paidKobo || 0), 0); const target = s.fundingTargetKobo; const me = members.find((m) => String(m.id) === String(userId));
  return { roomId: room._id, status: room.status, communicationStatus: room.communicationStatus || 'OPEN', capacity: room.capacity, memberCount: room.participants.length, spotsLeft: Math.max(0, room.capacity - room.participants.length),
    service: { category: s.categoryName, product: s.productName, plan: s.planName, icon: s.icon, billingPeriod: s.billingPeriod, durationMonths: s.durationMonths, sharingNotes: s.sharingNotes },
    price: s.price, totalKobo: s.totalKobo, perMemberKobo: s.perMemberKobo, fundingTargetKobo: target, feeRate: s.feeRate || 0,
    raisedKobo: raised, remainingKobo: Math.max(0, target - raised), pct: target ? Math.min(100, Math.floor((raised / target) * 100)) : 0, paidCount: members.filter((m) => m.status === 'FULLY_PAID').length, unpaidCount: members.filter((m) => m.status !== 'FULLY_PAID').length,
    purchaseStatus: s.purchaseStatus, fundedAt: s.fundedAt, purchasedAt: s.purchasedAt, activatedAt: s.activatedAt, note: s.note, members, me: me || null, paymentInProgress: !!pending };
}

export async function startContribution(roomId, user, requestedKobo) {
  const room = await Room.findOne({ _id: roomId, roomType: 'SUBSCRIPTION', participants: user._id });
  if (!room) throw httpError(409, 'This is not a subscription room you have joined.');
  const s = room.subscription; if (room.status !== 'OPEN' || s.purchaseStatus !== 'AWAITING_FUNDING') throw httpError(409, 'This room is no longer collecting contributions.');
  const c = await Contribution.findOneAndUpdate({ room: room._id, member: user._id }, { $setOnInsert: { requiredKobo: s.perMemberKobo } }, { upsert: true, new: true });
  const remaining = c.requiredKobo - c.paidKobo; if (remaining <= 0) throw httpError(409, 'You have already paid your share in full.');
  const amount = requestedKobo ?? remaining; if (!Number.isInteger(amount) || amount <= 0) throw httpError(400, 'Enter a valid amount.');
  if (amount > remaining) throw httpError(400, 'That is more than your remaining share.');
  if (amount < MIN_INSTALMENT && amount < remaining) throw httpError(400, 'The smallest part-payment is ₦100.');
  await Payment.updateMany({ contribution: c._id, status: 'PENDING' }, { status: 'FAILED', flag: 'SUPERSEDED' }); // one live attempt at a time (a late success of an old one is still handled safely)
  const fee = feeFor(amount, s.feeRate); const reference = 'O2G-SUB-' + crypto.randomBytes(8).toString('hex');
  await Payment.create({ kind: 'SUBSCRIPTION', customer: user._id, room: room._id, contribution: c._id, providerReference: reference, amount: amount + fee, commissionAmount: fee, shippingAmount: 0 });
  const ps = await paystack.initialize(user.email, amount + fee, reference, `${process.env.CLIENT_URL}/app/payment/success`);
  if (!ps?.data?.authorization_url) { await Payment.updateOne({ providerReference: reference }, { status: 'FAILED' }); await Contribution.updateOne({ _id: c._id }, { lastAttemptFailed: true }); await syncStatus(c._id); throw httpError(502, 'Could not start the payment. Please try again.'); }
  await Contribution.updateOne({ _id: c._id }, { lastAttemptFailed: false }); await syncStatus(c._id);
  return { authorizationUrl: ps.data.authorization_url, reference, contributionKobo: amount, feeKobo: fee, totalKobo: amount + fee };
}

// Called only from markPaid, i.e. after Paystack verification or a signed webhook. Idempotent. Only verified money is ever counted.
export async function markSubscriptionPaid(pay, io) {
  const session = await mongoose.startSession(); let result = null;
  try {
    await session.withTransaction(async () => {
      result = null; const claimed = await Payment.findOneAndUpdate({ _id: pay._id, status: { $ne: 'SUCCESS' } }, { status: 'SUCCESS', verifiedAt: new Date() }, { session }); if (!claimed) return; // duplicate webhook / verify
      const fee = pay.commissionAmount || 0, amount = pay.amount - fee; const room = await Room.findById(pay.room).session(session);
      const open = room && room.status === 'OPEN' && room.subscription?.purchaseStatus === 'AWAITING_FUNDING';
      // atomic cap: a member can never be credited more than their share, however many payments race
      const applied = open ? await Contribution.findOneAndUpdate({ _id: pay.contribution, $expr: { $lte: [{ $add: ['$paidKobo', amount] }, '$requiredKobo'] } }, { $inc: { paidKobo: amount, feePaidKobo: fee }, $set: { lastAttemptFailed: false, paidAt: new Date() } }, { new: true, session }) : null;
      if (applied) { await Room.updateOne({ _id: room._id }, { $inc: { acceptedProductTotal: amount } }, { session }); await Contribution.updateOne({ _id: applied._id }, { status: contributionStatus(applied) }, { session }); result = { applied, amount, room }; }
      else { await Contribution.updateOne({ _id: pay.contribution }, { $inc: { unappliedKobo: amount, feePaidKobo: fee }, $set: { refundDue: true } }, { session }); await Payment.updateOne({ _id: pay._id }, { flag: 'REFUND_DUE' }, { session }); result = { refundDue: true, amount, room }; }
    });
  } finally { await session.endSession(); }
  if (!result) return pay;
  const name = (await User.findById(pay.customer).select('fullName'))?.fullName || 'A member';
  if (result.applied) {
    const r = await Room.findById(pay.room).select('name capacity acceptedProductTotal closingThreshold'); const full = result.applied.paidKobo >= result.applied.requiredKobo;
    io?.to(`room:${pay.room}`).emit('room:progress-updated', { roomId: pay.room });
    notify(pay.customer, 'payment', full ? 'Your share is paid' : 'Contribution received', `${r?.name}: ${full ? 'your share is fully paid' : 'part of your share is paid'}.`, { kind: 'Room', id: pay.room }, io);
    if (full) await sys(pay.room, `${name} has paid their share.`, io);
    await closeIfFunded(pay.room, io);
  } else {
    notify(pay.customer, 'refund', 'Payment needs a refund', 'Your payment arrived after the room stopped collecting (or exceeded your share). An admin will refund it.', { kind: 'Room', id: pay.room }, io);
    for (const a of await admins()) notify(a._id, 'refund', 'Late subscription payment', `Payment ${pay.providerReference} could not be applied and needs a refund.`);
  }
  return pay;
}

export async function markSubscriptionFailed(reference) {
  const pay = await Payment.findOneAndUpdate({ providerReference: reference, kind: 'SUBSCRIPTION', status: 'PENDING' }, { status: 'FAILED', flag: 'GATEWAY_FAILED' }); if (!pay) return false;
  await Contribution.updateOne({ _id: pay.contribution }, { lastAttemptFailed: true }); await syncStatus(pay.contribution); return true;
}

// Fully funded => ordering closes and the moderator is asked to buy. We NEVER claim it was purchased or activated here.
export async function closeIfFunded(roomId, io) {
  const room = await Room.findOneAndUpdate({ _id: roomId, roomType: 'SUBSCRIPTION', status: 'OPEN', 'subscription.purchaseStatus': 'AWAITING_FUNDING', $expr: { $gte: ['$acceptedProductTotal', '$closingThreshold'] } },
    { $set: { status: 'CLOSED', closedAt: new Date(), 'subscription.purchaseStatus': 'FUNDED', 'subscription.fundedAt': new Date() } }, { new: true });
  if (!room) return false; // exactly one caller sees true
  io?.to(`room:${roomId}`).emit('room:closed', { roomId });
  await sys(roomId, 'The room is fully funded. Ordering is now closed. The moderator will purchase the subscription and confirm here once it is bought and activated.', io);
  for (const uid of room.participants) notify(uid, 'room', 'Room fully funded', `${room.name} has reached its funding goal. We will confirm when the subscription is purchased and activated.`, { kind: 'Room', id: room._id }, io);
  const to = room.assignedModerator ? [{ _id: room.assignedModerator }] : await admins();
  for (const m of to) notify(m._id, 'room', 'Subscription room funded: purchase needed', `${room.name} is fully funded. Buy the ${room.subscription.planName} subscription, then confirm it in the room.`, { kind: 'Room', id: room._id }, io);
  return true;
}

const NEXT = { FUNDED: 'PURCHASED', PURCHASED: 'ACTIVATED' };
export async function setPurchaseStatus(room, actor, status, note, io) {
  const cur = room.subscription?.purchaseStatus; if (NEXT[cur] !== status) throw httpError(409, cur === 'AWAITING_FUNDING' ? 'The room is not fully funded yet.' : `The subscription is already ${String(cur).toLowerCase()}.`);
  if (status === 'PURCHASED' && !note?.trim()) throw httpError(400, 'Add the purchase reference or a short note.');
  const set = { 'subscription.purchaseStatus': status, 'subscription.confirmedBy': actor._id, status: status === 'PURCHASED' ? 'PROCESSING' : 'COMPLETED', [`subscription.${status === 'PURCHASED' ? 'purchasedAt' : 'activatedAt'}`]: new Date(), ...(note?.trim() && { 'subscription.note': note.trim().slice(0, 300) }) };
  const upd = await Room.findOneAndUpdate({ _id: room._id, 'subscription.purchaseStatus': cur }, { $set: set }, { new: true }); if (!upd) throw httpError(409, 'Someone else just updated this room.');
  await audit(actor, 'SUBSCRIPTION_' + status, 'Room', room._id, { purchaseStatus: cur }, { purchaseStatus: status, note });
  await sys(room._id, status === 'PURCHASED' ? 'The moderator has purchased the subscription. Activation updates will follow here.' : 'The subscription is now activated. Enjoy!', io); io?.to(`room:${room._id}`).emit('room:progress-updated', { roomId: room._id });
  for (const uid of room.participants) notify(uid, 'room', status === 'PURCHASED' ? 'Subscription purchased' : 'Subscription activated', `${room.name}: ${status === 'PURCHASED' ? 'purchased' : 'activated'}.`, { kind: 'Room', id: room._id }, io);
  return upd;
}

// Admin cancelled the room: everybody who paid is owed their money back (the admin then records each refund).
export async function flagSubscriptionRefunds(room, io) {
  const due = await Contribution.find({ room: room._id, paidKobo: { $gt: 0 } }); await Contribution.updateMany({ room: room._id, paidKobo: { $gt: 0 } }, { refundDue: true });
  for (const c of due) notify(c.member, 'refund', 'Refund due', `${room.name} was cancelled. Your contribution will be refunded.`, { kind: 'Room', id: room._id }, io);
  return due.length;
}

export async function refundContribution(id, admin, transferReference, io) {
  const session = await mongoose.startSession(); let out;
  try {
    await session.withTransaction(async () => {
      const c = await Contribution.findById(id).session(session); if (!c) throw httpError(404, 'Not found');
      const total = c.paidKobo + c.unappliedKobo + c.feePaidKobo; if (total <= 0) throw httpError(409, 'There is nothing to refund.');
      const room = await Room.findById(c.room).session(session);
      if (c.paidKobo > 0 && room.status !== 'CANCELLED' && !['AWAITING_FUNDING', 'FUNDED'].includes(room.subscription.purchaseStatus)) throw httpError(409, 'The subscription has already been purchased. Handle this refund manually after review.');
      await Contribution.updateOne({ _id: c._id }, { $inc: { refundedKobo: total }, $set: { paidKobo: 0, unappliedKobo: 0, feePaidKobo: 0, refundDue: false, lastAttemptFailed: false, status: 'REFUNDED', refundedAt: new Date(), refundReference: transferReference, refundedBy: admin._id } }, { session });
      await Payment.updateMany({ contribution: c._id, status: 'SUCCESS' }, { flag: 'REFUNDED' }, { session });
      if (c.paidKobo > 0) await Room.updateOne({ _id: room._id }, { $inc: { acceptedProductTotal: -c.paidKobo } }, { session });
      if (room.status === 'CLOSED' && room.subscription.purchaseStatus === 'FUNDED') await Room.updateOne({ _id: room._id }, { $set: { status: 'OPEN', 'subscription.purchaseStatus': 'AWAITING_FUNDING' }, $unset: { closedAt: 1, 'subscription.fundedAt': 1 } }, { session }); // no longer fully funded
      await audit(admin, 'SUBSCRIPTION_REFUND', 'SubscriptionContribution', c._id, { paidKobo: c.paidKobo, unappliedKobo: c.unappliedKobo }, { refundedKobo: total, transferReference }, session); out = { contribution: c, room, total };
    });
  } finally { await session.endSession(); }
  io?.to(`room:${out.room._id}`).emit('room:progress-updated', { roomId: out.room._id });
  notify(out.contribution.member, 'refund', 'Refund completed', `${out.room.name}: your refund of ₦${(out.total / 100).toLocaleString('en-NG')} has been sent.`, { kind: 'Room', id: out.room._id }, io);
  return out;
}
