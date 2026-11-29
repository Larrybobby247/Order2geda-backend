import { Router } from 'express';
import { z } from 'zod';
import { Room } from '../models/index.js';
import { requireAuth, requireVerified, wrap } from '../middleware/auth.js';
import { fundingSummary, startContribution, setPurchaseStatus } from '../services/subscriptionService.js';
import { httpError } from '../utils/httpError.js';
const r = Router(); r.use(requireAuth);
const seeable = (req) => ({ _id: req.params.roomId, roomType: 'SUBSCRIPTION', $or: [{ participants: req.user._id }, { assignedModerator: req.user._id }, ...(req.user.role === 'ADMIN' ? [{}] : [])] });
// Funding progress, every member's payment status and the caller's own share.
r.get('/rooms/:roomId', wrap(async (req, res) => { const room = await Room.findOne(seeable(req)); if (!room) return res.status(404).json({ error: 'Subscription room not found' }); res.json(await fundingSummary(room, req.user._id)); }));
// Make Payment: the amount defaults to the member's remaining share; the server decides what is owed. Verification is the shared /orders/payments/verify + webhook.
r.post('/rooms/:roomId/pay', requireVerified, wrap(async (req, res) => {
  if (req.body?.acceptPolicies !== true) throw httpError(400, 'You must accept the payment and refund policies');
  const { amountKobo } = z.object({ amountKobo: z.number().int().positive().optional() }).parse(req.body); res.json(await startContribution(req.params.roomId, req.user, amountKobo));
}));
// Moderator/admin confirms the real-world purchase and activation. Funding alone never marks a subscription as bought.
r.post('/rooms/:roomId/purchase-status', wrap(async (req, res) => {
  const room = await Room.findOne({ _id: req.params.roomId, roomType: 'SUBSCRIPTION' }); if (!room) return res.status(404).json({ error: 'Subscription room not found' });
  if (!(req.user.role === 'ADMIN' || room.assignedModerator?.equals(req.user._id))) return res.status(403).json({ error: 'Only the room moderator can confirm the purchase' });
  const d = z.object({ status: z.enum(['PURCHASED', 'ACTIVATED']), note: z.string().max(300).optional() }).parse(req.body); await setPurchaseStatus(room, req.user, d.status, d.note, req.app.get('io'));
  res.json(await fundingSummary(await Room.findById(room._id), req.user._id));
}));
export default r;
