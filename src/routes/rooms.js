import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { ChatRead, Room, Product, Message, SubscriptionContribution } from '../models/index.js';
import { requireAuth, requireVerified, wrap } from '../middleware/auth.js';
import { closingThreshold } from '../utils/money.js';
import { canonState, key } from '../utils/locations.js';
import { assertEditable } from '../services/orderService.js';
import { getSetting } from '../services/settings.js';
import { cached } from '../services/cache.js';
import { sendTemplate } from '../services/notify.js';
import { fetchPreview } from '../utils/linkPreview.js';
import { addProducts, addParticipant } from '../services/roomService.js';
import { subscriptionRoomFields } from '../services/subscriptionService.js';
import { deliveryOverview, updateDelivery, queueDeliveryRecalc } from '../services/deliveryService.js';
import { DELIVERY_METHODS } from '../utils/delivery.js';
import { CAPACITY, validCapacity } from '../utils/pricing.js';
import { httpError } from '../utils/httpError.js';
const r = Router();
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const pub = 'name description shoppingPlatform category coverImage targetAmount bufferPercentage closingThreshold acceptedProductTotal status deadline participants createdAt visibility roomType capacity communicationStatus subscription.planName subscription.productName subscription.icon subscription.perMemberKobo subscription.billingPeriod subscription.purchaseStatus';
r.get('/', wrap(async (req, res) => {
  const { q, platform, category, status = 'OPEN', sort = 'new', state, area, nearState, nearArea, type } = req.query; const page = Math.max(1, Number(req.query.page) || 1), limit = Math.min(Number(req.query.limit) || 20, 50);
  const m = { visibility: 'PUBLIC', status }; // private rooms are never listed
  if (type === 'SUBSCRIPTION') m.roomType = 'SUBSCRIPTION'; else if (type === 'PHYSICAL') m.roomType = { $ne: 'SUBSCRIPTION' }; // legacy rooms have no roomType and count as physical
  if (platform) m.shoppingPlatform = String(platform); if (category) m.category = String(category);
  if (canonState(state)) m.stateKey = key(canonState(state)); if (state && area) m.areaKey = key(area);
  if (q) m.name = new RegExp(String(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const ns = key(canonState(nearState)), na = key(nearArea);
  const score = { $add: [ns && na ? { $cond: [{ $and: [{ $eq: ['$stateKey', ns] }, { $eq: ['$areaKey', na] }] }, 2, 0] }  : 0, ns ? { $cond: [{ $eq: ['$stateKey', ns] }, 1, 0] } : 0] };
  const order = sort === 'nearby' && ns ? { score: -1, createdAt: -1 } : sort === 'progress' ? { acceptedProductTotal: -1 } : { createdAt: -1 };
  const rooms = await cached('rooms:' + JSON.stringify(req.query), 15, () => Room.aggregate([{ $match: m }, { $addFields: { score } }, { $sort: order }, { $skip: (page - 1) * limit }, { $limit: limit },
    { $project: { roomType: 1, capacity: 1, communicationStatus: 1, 'subscription.planName': 1, 'subscription.productName': 1, 'subscription.icon': 1, 'subscription.perMemberKobo': 1, 'subscription.billingPeriod': 1, 'subscription.purchaseStatus': 1, name: 1, description: 1, shoppingPlatform: 1, category: 1, coverImage: 1, targetAmount: 1, bufferPercentage: 1, closingThreshold: 1, acceptedProductTotal: 1, status: 1, deadline: 1, createdAt: 1, visibility: 1, state: 1, area: 1, participantCount: { $size: '$participants' }, match: { $switch: { branches: [{ case: { $eq: ['$score', 3] }, then: 'area' }, { case: { $gte: ['$score', 1] }, then: 'state' }], default: null } } } }]));
  res.json(rooms);
}));
const phys = z.object({ name: z.string().min(3), description: z.string().optional(), shoppingPlatform: z.string().trim().min(1).max(40), category: z.string().optional(), coverImage: z.string().url().optional(), targetAmount: z.number().int().positive(), bufferPercentage: z.number().min(0).optional(), visibility: z.enum(['PUBLIC', 'PRIVATE']), deadline: z.string().optional(), state: z.string().min(2), area: z.string().trim().min(2).max(60),
  capacity: z.number().int().optional(), delivery: z.object({ method: z.enum(DELIVERY_METHODS).default('EQUAL'), estimatedFee: z.number().int().min(0).max(1e10).default(0) }).optional() });
const subs = z.object({ roomType: z.literal('SUBSCRIPTION'), planId: z.string().length(24), capacity: z.number().int(), name: z.string().trim().min(3).max(80).optional(), description: z.string().max(500).optional(), coverImage: z.string().url().optional(), visibility: z.enum(['PUBLIC', 'PRIVATE']), state: z.string().optional(), area: z.string().trim().max(60).optional() });
r.post('/', requireAuth, requireVerified, wrap(async (req, res) => {
  const isSub = req.body?.roomType === 'SUBSCRIPTION'; let fields, vis;
  if (isSub) { // digital subscription: price, plan and billing come ONLY from the catalogue. Any price sent by the client is ignored.
    const d = subs.parse(req.body); vis = d.visibility; fields = await subscriptionRoomFields(d);
    if (d.state) { const st = canonState(d.state); if (!st) return res.status(400).json({ error: 'Choose a valid Nigerian state' }); Object.assign(fields, { state: st, stateKey: key(st), ...(d.area && { area: d.area, areaKey: key(d.area) }) }); }
    if (d.coverImage) fields.coverImage = d.coverImage;
  } else {
    const { delivery, capacity = CAPACITY.DEFAULT, ...d } = phys.parse(req.body); vis = d.visibility; const st = canonState(d.state); if (!st) return res.status(400).json({ error: 'Choose a valid Nigerian state' });
    if (!validCapacity(capacity)) throw httpError(400, `Room size must be between ${CAPACITY.MIN} and ${CAPACITY.MAX} members.`, 'BAD_CAPACITY');
    const min = Number(await getSetting('minPhysicalOrderKobo')); // the minimum applies to the order value only: delivery is not counted, and subscription rooms are exempt
    if (d.targetAmount < min) throw httpError(400, `A shopping room needs an estimated order value of at least ₦${(min / 100).toLocaleString('en-NG')} (delivery fee not included).`, 'MIN_ORDER');
    const buf = Math.min(d.bufferPercentage ?? await getSetting('bufferPercentage'), await getSetting('maxBufferPercentage'));
    fields = { ...d, roomType: 'PHYSICAL', capacity, state: st, area: d.area, stateKey: key(st), areaKey: key(d.area), bufferPercentage: buf, closingThreshold: closingThreshold(d.targetAmount, buf), delivery: { method: delivery?.method || 'EQUAL', estimatedFee: delivery?.estimatedFee || 0, feeStatus: 'ESTIMATED', updatedAt: new Date() } };
  }
  let token; const extra = {};
  if (vis === 'PRIVATE') { token = crypto.randomBytes(24).toString('hex'); extra.invitationTokenHash = hash(token); extra.invitationExpiresAt = new Date(Date.now() + 7 * 864e5); }
  const room = await Room.create({ ...fields, visibility: vis, ...extra, creator: req.user._id, participants: [req.user._id] }); // the creator is member #1 of the capacity
  res.status(201).json({ room, inviteToken: token });
}));
r.post('/join-by-token', requireAuth, wrap(async (req, res) => {
  const room = await Room.findOne({ invitationTokenHash: hash(req.body.token || ''), invitationExpiresAt: { $gt: new Date() } }).select('_id');
  if (!room) return res.status(404).json({ error: 'Invalid or expired invitation' });
  await addParticipant(room._id, req.user._id); res.json({ roomId: room._id }); // closed or full rooms refuse new members; existing members can always come back
}));
r.get('/mine', requireAuth, wrap(async (req, res) => {
  const rooms = await Room.find({ participants: req.user._id }).select(pub).sort({ updatedAt: -1 }).limit(50).lean();
  const reads = await ChatRead.find({ user: req.user._id, room: { $in: rooms.map((x) => x._id) } }).lean();
  res.json(await Promise.all(rooms.map(async (x) => ({ ...x, participantCount: x.participants.length, participants: undefined,
    unread: await Message.countDocuments({ room: x._id, deletedAt: null, sender: { $ne: req.user._id }, createdAt: { $gt: reads.find((y) => y.room.equals(x._id))?.lastReadAt || new Date(0) } }) }))));
}));
r.patch('/products/:pid', requireAuth, wrap(async (req, res) => { // unpaid drafts only; paid items are locked
  const d = prod.partial().parse(req.body); const p = await Product.findOne({ _id: req.params.pid, customer: req.user._id, status: 'ACTIVE' }); if (!p) return res.status(404).json({ error: 'Not found' });
  if (!(await Room.exists({ _id: p.room, status: 'OPEN' }))) return res.status(409).json({ error: 'Room is closed; products are read-only' });
  await assertEditable(p); Object.assign(p, d, { verificationStatus: 'PENDING', order: undefined }); await p.save(); queueDeliveryRecalc(p.room); res.json(p);
}));
r.delete('/products/:pid', requireAuth, wrap(async (req, res) => {
  const p = await Product.findOne({ _id: req.params.pid, customer: req.user._id, status: 'ACTIVE' }); if (!p) return res.status(404).json({ error: 'Not found' });
  if (!(await Room.exists({ _id: p.room, status: 'OPEN' }))) return res.status(409).json({ error: 'Room is closed; products are read-only' });
  await assertEditable(p); await p.deleteOne(); queueDeliveryRecalc(p.room); res.json({ deleted: true });
}));
r.get('/:id', requireAuth, wrap(async (req, res) => {
  const room = await Room.findById(req.params.id).select('-invitationTokenHash').lean();
  const ok = room && (room.visibility === 'PUBLIC' || req.user.role === 'ADMIN' || room.participants.some((p) => p.equals(req.user._id)) || room.assignedModerator?.equals(req.user._id));
  ok ? res.json(room) : res.status(404).json({ error: 'Not found' });
}));
r.post('/:id/join', requireAuth, requireVerified, wrap(async (req, res) => {
  const room = await Room.findById(req.params.id);
  if (!room) return res.status(404).json({ error: 'Not found' });
  if (room.visibility === 'PRIVATE') return res.status(403).json({ error: 'Use your invitation link' });
  const { alreadyMember } = await addParticipant(room._id, req.user._id); // 409 when closed or full
  if (!alreadyMember) { const m = await Message.create({ room: room._id, content: `${req.user.fullName} joined the room`, messageType: 'SYSTEM' }); req.app.get('io')?.to(`room:${room._id}`).emit('message:new', m); if (room.roomType !== 'SUBSCRIPTION') queueDeliveryRecalc(room._id); }
  req.app.get('io')?.to(`room:${room._id}`).emit('room:member-joined', { userId: req.user._id }); res.json({ joined: true });
}));
r.post('/:id/leave', requireAuth, wrap(async (req, res) => {
  const paid = await SubscriptionContribution.exists({ room: req.params.id, member: req.user._id, $or: [{ paidKobo: { $gt: 0 } }, { unappliedKobo: { $gt: 0 } }] });
  if (paid) return res.status(409).json({ error: 'You have already contributed to this subscription. Ask an admin for a refund before leaving.' });
  const n = await Room.updateOne({ _id: req.params.id, status: 'OPEN', creator: { $ne: req.user._id } }, { $pull: { participants: req.user._id } }); res.json({ left: n.modifiedCount === 1 });
}));
r.post('/:id/invite/regenerate', requireAuth, wrap(async (req, res) => {
  const token = crypto.randomBytes(24).toString('hex');
  const n = await Room.updateOne({ _id: req.params.id, creator: req.user._id, visibility: 'PRIVATE' }, { invitationTokenHash: hash(token), invitationExpiresAt: new Date(Date.now() + 7 * 864e5) });
  n.matchedCount ? res.json({ inviteToken: token }) : res.status(404).json({ error: 'Not found' });
}));
r.post('/:id/invite/revoke', requireAuth, wrap(async (req, res) => { await Room.updateOne({ _id: req.params.id, creator: req.user._id }, { $unset: { invitationTokenHash: 1 } }); res.json({ revoked: true }); }));
const prod = z.object({ name: z.string().min(1), price: z.number().int().positive(), quantity: z.number().int().positive(), image: z.string().url().optional(), productUrl: z.string().url().optional(), category: z.string().optional(), size: z.string().optional(), colour: z.string().optional(), description: z.string().optional(), instructions: z.string().optional() });
r.get('/:id/products/mine', requireAuth, wrap(async (req, res) => res.json(await Product.find({ room: req.params.id, customer: req.user._id }).lean())));
r.post('/:id/products', requireAuth, requireVerified, wrap(async (req, res) => res.status(201).json(await addProducts(req.params.id, req.user._id, z.array(prod).min(1).max(30).parse(req.body.items)))));
r.get('/:id/messages', requireAuth, wrap(async (req, res) => {
  const room = await Room.findOne({ _id: req.params.id, $or: [{ participants: req.user._id }, { assignedModerator: req.user._id }] }).select('_id');
  if (!room) return res.status(403).json({ error: 'Not a member' });
  const f = { room: room._id, deletedAt: null }; if (req.query.before) f.createdAt = { $lt: new Date(req.query.before) };
  res.json((await Message.find(f).sort({ createdAt: -1 }).limit(40).populate('sender', 'fullName profileImage role').populate({ path: 'replyTo', select: 'content sender', populate: { path: 'sender', select: 'fullName' } }).lean()).reverse());
}));
r.get('/:id/members', requireAuth, wrap(async (req, res) => {
  const room = await Room.findOne({ _id: req.params.id, $or: [{ participants: req.user._id }, { assignedModerator: req.user._id }, ...(req.user.role === 'ADMIN' ? [{}] : [])] }).populate('participants', 'fullName profileImage').populate('assignedModerator', 'fullName').lean();
  if (!room) return res.status(403).json({ error: 'Not a member' });
  res.json({ members: room.participants, moderator: room.assignedModerator, creator: room.creator });
}));
r.post('/:id/read', requireAuth, wrap(async (req, res) => { await ChatRead.updateOne({ user: req.user._id, room: req.params.id }, { lastReadAt: new Date() }, { upsert: true }); res.json({ ok: true }); }));
r.post('/:id/invite/email', requireAuth, wrap(async (req, res) => { // note: issues a fresh link, which replaces the previous one
  const email = z.string().email().parse(req.body.email);
  const room = await Room.findOne({ _id: req.params.id, creator: req.user._id, visibility: 'PRIVATE', status: 'OPEN' }); if (!room) return res.status(404).json({ error: 'Not found' });
  const token = crypto.randomBytes(24).toString('hex'); await Room.updateOne({ _id: room._id }, { invitationTokenHash: hash(token), invitationExpiresAt: new Date(Date.now() + 7 * 864e5) });
  sendTemplate(email, 'roomInvitation', { inviter: req.user.fullName, room: room.name, platform: room.shoppingPlatform, path: `/invite/${token}` }); res.json({ sent: true });
}));
r.get('/:id/link-preview', requireAuth, wrap(async (req, res) => {
  if (!(await Room.exists({ _id: req.params.id, $or: [{ participants: req.user._id }, { assignedModerator: req.user._id }] }))) return res.status(403).json({ error: 'Not a member' });
  try { res.json(await cached('lp:' + req.query.url, 3600, () => fetchPreview(String(req.query.url)))); } catch { res.status(404).json({ error: 'No preview' }); }
}));
// ---- Communication is separate from ordering: closing ordering (status) never silences the room. Only the assigned moderator or an admin closes/reopens chat.
r.post('/:id/communication', requireAuth, wrap(async (req, res) => {
  const { status } = z.object({ status: z.enum(['OPEN', 'CLOSED']) }).parse(req.body); const room = await Room.findById(req.params.id); if (!room) return res.status(404).json({ error: 'Not found' });
  if (!(req.user.role === 'ADMIN' || room.assignedModerator?.equals(req.user._id))) return res.status(403).json({ error: 'Only the room moderator can open or close communication' });
  if ((room.communicationStatus || 'OPEN') !== status) {
    await Room.updateOne({ _id: room._id }, status === 'CLOSED' ? { $set: { communicationStatus: 'CLOSED', communicationClosedAt: new Date() } } : { $set: { communicationStatus: 'OPEN' }, $unset: { communicationClosedAt: 1 } });
    const m = await Message.create({ room: room._id, content: status === 'CLOSED' ? 'The moderator has closed communication. You can still read earlier messages and order updates.' : 'Communication has been reopened.', messageType: 'SYSTEM' });
    const io = req.app.get('io'); io?.to(`room:${room._id}`).emit('message:new', m); io?.to(`room:${room._id}`).emit('room:communication', { roomId: room._id, status });
  }
  res.json({ communicationStatus: status });
}));
// ---- Delivery-fee sharing (shopping rooms only)
const seeRoom = (req) => ({ _id: req.params.id, $or: [{ participants: req.user._id }, { assignedModerator: req.user._id }, ...(req.user.role === 'ADMIN' ? [{}] : [])] });
r.get('/:id/delivery', requireAuth, wrap(async (req, res) => { const room = await Room.findOne(seeRoom(req)); if (!room) return res.status(403).json({ error: 'Not a member' }); res.json(await deliveryOverview(room)); }));
r.put('/:id/delivery', requireAuth, wrap(async (req, res) => {
  const d = z.object({ feeKobo: z.number().int().min(0).max(1e10).optional(), method: z.enum(DELIVERY_METHODS).optional(), confirm: z.boolean().optional() }).refine((x) => x.feeKobo !== undefined || x.method, 'Nothing to update').refine((x) => !x.confirm || x.feeKobo !== undefined, 'Enter the confirmed fee').parse(req.body);
  const room = await Room.findOne(seeRoom(req)); if (!room) return res.status(403).json({ error: 'Not a member' }); res.json(await updateDelivery(room, req.user, d, req.app.get('io')));
}));
export default r;
