import { Router } from 'express';
import { requireAuth, wrap } from '../middleware/auth.js';
import { publicCatalog, resolvePlan } from '../services/catalog.js';
const r = Router(); r.use(requireAuth);
// Backend-driven catalogue: categories -> products -> plans, with prices already converted. Members can read it; only admins change it.
r.get('/', wrap(async (req, res) => res.json(await publicCatalog())));
// Authoritative price quote for a plan at a given room size (the same maths used when the room is created).
r.get('/plans/:planId/quote', wrap(async (req, res) => {
  const { plan, snap, split, min, max } = await resolvePlan(req.params.planId, Number(req.query.capacity) || 10);
  res.json({ planId: plan._id, name: plan.name, currency: snap.currency, officialPrice: snap.officialPrice, exchangeRate: snap.exchangeRate, totalKobo: snap.convertedKobo, ...split, minMembers: min, maxMembers: max });
}));
export default r;
