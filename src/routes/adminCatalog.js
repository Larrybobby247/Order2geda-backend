// Admin: catalogue management, exchange rate, subscription funding monitor, shared-delivery monitor. Mounted on /api/admin.
import { Router } from 'express';
import { z } from 'zod';
import { CatalogCategory, CatalogProduct, CatalogPlan, SubscriptionContribution, Room, Payment, Setting, ShippingInvoice } from '../models/index.js';
import { requireAuth, requireRole, wrap } from '../middleware/auth.js';
import { audit } from '../services/audit.js';
import { getRate, seedCatalog } from '../services/catalog.js';
import { refundContribution, fundingSummary } from '../services/subscriptionService.js';
import { deliveryOverview, verifyDelivery } from '../services/deliveryService.js';
import { reconcilePayments } from '../services/sweeper.js';
import { markPaid } from '../services/orderService.js';
import * as paystack from '../services/paystack.js';
import { httpError } from '../utils/httpError.js';
const r = Router(); r.use(requireAuth, requireRole('ADMIN'));
const slug = z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,40}$/, 'Use lowercase letters, numbers and dashes');
r.get('/catalog', wrap(async (req, res) => { const [rate, categories, products, plans] = await Promise.all([getRate(), CatalogCategory.find().sort({ sortOrder: 1 }).lean(), CatalogProduct.find().sort({ sortOrder: 1 }).lean(), CatalogPlan.find().sort({ sortOrder: 1 }).lean()]); res.json({ exchangeRate: rate, categories, products, plans }); }));
// Changing the rate affects only rooms created afterwards; existing rooms keep their price snapshot.
r.put('/catalog/rate', wrap(async (req, res) => {
  const { rate } = z.object({ rate: z.number().min(1).max(100000) }).parse(req.body); const prev = await getRate();
  await Setting.findOneAndUpdate({ key: 'usdNgnRate' }, { value: rate }, { upsert: true }); await audit(req.user, 'EXCHANGE_RATE', 'Setting', undefined, { usdNgnRate: prev }, { usdNgnRate: rate }); res.json({ exchangeRate: rate });
}));
r.post('/catalog/seed', wrap(async (req, res) => res.json({ created: await seedCatalog() })));
const logo = z.string().url().max(500).or(z.literal('')).optional(); // image URL (uploaded or pasted); empty string clears it
const cat = z.object({ slug, name: z.string().trim().min(2).max(60), description: z.string().max(200).optional(), icon: z.string().max(8).optional(), logo, kind: z.enum(['PHYSICAL', 'SUBSCRIPTION']).default('SUBSCRIPTION'), sortOrder: z.number().int().optional(), active: z.boolean().optional() });
const prod = z.object({ slug, category: slug, name: z.string().trim().min(2).max(60), description: z.string().max(200).optional(), icon: z.string().max(8).optional(), logo, website: z.string().url().or(z.literal('')).optional(), sortOrder: z.number().int().optional(), active: z.boolean().optional() });
const planBase = z.object({ slug, product: z.string().length(24), name: z.string().trim().min(2).max(80), description: z.string().max(300).optional(), logo, planGroup: slug.optional(), currency: z.enum(['USD', 'NGN']), officialPrice: z.number().int().min(1).max(1e12),
  billingPeriod: z.enum(['MONTHLY', 'QUARTERLY', 'SEMI_ANNUAL', 'YEARLY', 'ONE_TIME']).default('MONTHLY'), durationMonths: z.number().int().min(0).max(60).default(1), minMembers: z.number().int().min(2).max(10).default(2), maxMembers: z.number().int().min(2).max(10).default(10),
  groupEligible: z.boolean().default(false), sharingNotes: z.string().max(400).optional(), priceVerified: z.boolean().default(false), sourceNote: z.string().max(500).optional(), sortOrder: z.number().int().optional(), active: z.boolean().default(true) });
const plan = planBase.refine((p) => p.minMembers <= p.maxMembers, 'Minimum members cannot exceed maximum');
const create = (Model, schema, type) => wrap(async (req, res) => { const d = schema.parse(req.body); const doc = await Model.create({ ...d, ...(d.priceVerified && { verifiedAt: new Date(), verifiedBy: req.user._id }) }); await audit(req.user, `CATALOG_${type}_CREATED`, type, doc._id, null, doc.toObject()); res.status(201).json(doc); });
r.post('/catalog/categories', create(CatalogCategory, cat, 'CatalogCategory')); r.post('/catalog/products', create(CatalogProduct, prod, 'CatalogProduct')); r.post('/catalog/plans', create(CatalogPlan, plan, 'CatalogPlan'));
const patch = (Model, schema, type) => wrap(async (req, res) => {
  const prev = await Model.findById(req.params.id); if (!prev) return res.status(404).json({ error: 'Not found' }); const d = schema.partial().parse(req.body); const set = { ...d };
  if (type === 'CatalogPlan') { // a changed price/currency is no longer verified unless the admin re-verifies in the same request
    const priceChanged = (d.officialPrice !== undefined && d.officialPrice !== prev.officialPrice) || (d.currency && d.currency !== prev.currency);
    if (priceChanged && d.priceVerified === undefined) set.priceVerified = false;
    if (set.priceVerified === true) Object.assign(set, { verifiedAt: new Date(), verifiedBy: req.user._id });
    const min = d.minMembers ?? prev.minMembers, max = d.maxMembers ?? prev.maxMembers; if (min > max) throw httpError(400, 'Minimum members cannot exceed maximum');
  }
  const doc = await Model.findByIdAndUpdate(req.params.id, { $set: set }, { new: true }); await audit(req.user, `CATALOG_${type}_UPDATED`, type, doc._id, prev.toObject(), doc.toObject()); res.json(doc); // existing rooms keep their own price snapshot
});
r.patch('/catalog/categories/:id', patch(CatalogCategory, cat, 'CatalogCategory')); r.patch('/catalog/products/:id', patch(CatalogProduct, prod, 'CatalogProduct')); r.patch('/catalog/plans/:id', patch(CatalogPlan, planBase, 'CatalogPlan'));

// ---- subscription rooms: funding + member payments
r.get('/subscriptions/rooms', wrap(async (req, res) => {
  const f = { roomType: 'SUBSCRIPTION', ...(req.query.status && { status: String(req.query.status) }) }; const rooms = await Room.find(f).sort({ createdAt: -1 }).limit(200).lean();
  const agg = await SubscriptionContribution.aggregate([{ $match: { room: { $in: rooms.map((x) => x._id) } } }, { $group: { _id: '$room', raised: { $sum: '$paidKobo' }, paid: { $sum: { $cond: [{ $eq: ['$status', 'FULLY_PAID'] }, 1, 0] } }, refundDue: { $sum: { $cond: ['$refundDue', 1, 0] } } } }]);
  const totals = { rooms: rooms.length, raisedKobo: agg.reduce((s, a) => s + a.raised, 0), fundedRooms: rooms.filter((x) => ['FUNDED', 'PURCHASED', 'ACTIVATED'].includes(x.subscription?.purchaseStatus)).length, refundsDue: agg.reduce((s, a) => s + a.refundDue, 0) };
  res.json({ totals, rooms: rooms.map((x) => { const a = agg.find((g) => g._id.equals(x._id)); return { _id: x._id, name: x.name, status: x.status, communicationStatus: x.communicationStatus || 'OPEN', product: x.subscription?.productName, plan: x.subscription?.planName, capacity: x.capacity, members: x.participants.length, fundingTargetKobo: x.subscription?.fundingTargetKobo, raisedKobo: a?.raised || 0, paidMembers: a?.paid || 0, purchaseStatus: x.subscription?.purchaseStatus, refundsDue: a?.refundDue || 0, price: x.subscription?.price, createdAt: x.createdAt }; }) });
}));
r.get('/subscriptions/rooms/:id', wrap(async (req, res) => {
  const room = await Room.findOne({ _id: req.params.id, roomType: 'SUBSCRIPTION' }); if (!room) return res.status(404).json({ error: 'Not found' });
  const [summary, payments, contributions] = await Promise.all([fundingSummary(room), Payment.find({ room: room._id, kind: 'SUBSCRIPTION' }).populate('customer', 'fullName email').sort({ createdAt: -1 }).limit(200).lean(), SubscriptionContribution.find({ room: room._id }).lean()]);
  res.json({ summary, payments, contributions });
}));
r.post('/subscriptions/contributions/:id/refund', wrap(async (req, res) => { const { transferReference } = z.object({ transferReference: z.string().min(3).max(80) }).parse(req.body); const out = await refundContribution(req.params.id, req.user, transferReference, req.app.get('io')); res.json({ refundedKobo: out.total }); }));
// Admin re-check of one payment straight from Paystack (fixes payments that succeeded at Paystack but were never recorded).
r.post('/payments/:id/reverify', wrap(async (req, res) => {
  const p = await Payment.findById(req.params.id); if (!p) return res.status(404).json({ error: 'Not found' }); if (p.status === 'SUCCESS') return res.json({ status: 'SUCCESS', message: 'Already confirmed.' });
  const v = await paystack.verify(p.providerReference); const st = v?.data?.status; if (st !== 'success') return res.json({ status: p.status, paystack: st || v?.message || 'unknown', message: `Paystack reports this payment as "${st || 'not found'}".` });
  try { await markPaid(p.providerReference, v.data, req.app.get('io')); } catch (e) { return res.status(409).json({ error: `Paystack says it succeeded but it could not be applied: ${e.message}. Paystack amount ${v.data.amount}, requested ${v.data.requested_amount ?? 'n/a'}, expected ${p.amount}.` }); }
  await audit(req.user, 'PAYMENT_REVERIFIED', 'Payment', p._id, { status: p.status }, { status: 'SUCCESS' }); res.json({ status: (await Payment.findById(p._id)).status, message: 'Payment confirmed.' });
}));
r.post('/payments/reconcile', wrap(async (req, res) => res.json(await reconcilePayments(req.app.get('io')))));

// ---- physical rooms: shared delivery fees
r.get('/delivery/rooms', wrap(async (req, res) => {
  const rooms = await Room.find({ roomType: { $ne: 'SUBSCRIPTION' }, 'delivery.method': { $exists: true }, ...(req.query.status && { status: String(req.query.status) }) }).sort({ createdAt: -1 }).limit(100).populate('assignedModerator', 'fullName');
  const inv = await ShippingInvoice.aggregate([{ $match: { room: { $in: rooms.map((x) => x._id) }, status: { $in: ['PUBLISHED', 'PAID'] } } }, { $group: { _id: { room: '$room', s: '$status' }, t: { $sum: '$amount' } } }]);
  const out = []; for (const x of rooms) { const ov = await deliveryOverview(x); const g = (s) => inv.find((i) => i._id.room.equals(x._id) && i._id.s === s)?.t || 0;
    out.push({ _id: x._id, name: x.name, status: x.status, capacity: x.capacity, members: x.participants.length, method: ov.method, feeStatus: ov.feeStatus, totalFeeKobo: ov.totalFeeKobo, sharedBy: ov.memberCount, receivedKobo: g('PAID'), outstandingKobo: g('PUBLISHED'), estimatedOrderKobo: x.targetAmount, acceptedKobo: x.acceptedProductTotal, moderator: x.assignedModerator?.fullName || null, verified: ov.verified, verifiedAt: ov.verifiedAt }); }
  res.json(out);
}));
r.post('/delivery/rooms/:id/verify', wrap(async (req, res) => { const room = await Room.findById(req.params.id); if (!room) return res.status(404).json({ error: 'Not found' }); await verifyDelivery(room, req.user, req.app.get('io')); res.json({ verified: true }); }));
export default r;
