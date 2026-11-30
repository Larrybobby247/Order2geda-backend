import { CatalogCategory, CatalogProduct, CatalogPlan } from '../models/index.js';
import { getSetting } from './settings.js';
import { httpError } from '../utils/httpError.js';
import { toKobo, priceSnapshot, splitSubscription, validCapacity, CAPACITY, DEFAULT_USD_NGN_RATE } from '../utils/pricing.js';
import { CATEGORIES, PRODUCTS } from './catalogSeed.js';

export async function getRate() { const r = Number(await getSetting('usdNgnRate')); return r > 0 ? r : DEFAULT_USD_NGN_RATE; }

// Why a plan cannot be used to open a room right now (null = it can).
export const unavailableReason = (plan, product, category) =>
  !category?.active || !product?.active || !plan.active ? 'Currently unavailable' : !plan.groupEligible ? 'Group sharing is not enabled for this plan' : !plan.priceVerified ? 'Price awaiting admin verification' : null;

export const groupOf = (plan) => plan.planGroup || String(plan.slug).replace(/-(monthly|quarterly|yearly|annual)$/, '');
const decoratePlan = (plan, product, category, rate) => ({ _id: plan._id, slug: plan.slug, planGroup: groupOf(plan), logo: plan.logo || product?.logo, name: plan.name, description: plan.description, currency: plan.currency, officialPrice: plan.officialPrice, exchangeRate: plan.currency === 'USD' ? rate : null,
  convertedKobo: toKobo(plan, rate), billingPeriod: plan.billingPeriod, durationMonths: plan.durationMonths, minMembers: Math.max(CAPACITY.MIN, plan.minMembers || CAPACITY.MIN), maxMembers: Math.min(CAPACITY.MAX, plan.maxMembers || CAPACITY.MAX),
  sharingNotes: plan.sharingNotes, priceVerified: plan.priceVerified, groupEligible: plan.groupEligible, unavailableReason: unavailableReason(plan, product, category), available: !unavailableReason(plan, product, category) });

// What members see when creating a room. Inactive items are hidden; plans that cannot be used are shown disabled with the reason.
export async function publicCatalog() {
  const [rate, cats, prods, plans] = await Promise.all([getRate(), CatalogCategory.find({ active: true }).sort({ sortOrder: 1, name: 1 }).lean(), CatalogProduct.find({ active: true }).sort({ sortOrder: 1, name: 1 }).lean(), CatalogPlan.find({ active: true }).sort({ sortOrder: 1, name: 1 }).lean()]);
  const catBySlug = Object.fromEntries(cats.map((c) => [c.slug, c]));
  const minPhysicalOrderKobo = Number(await getSetting('minPhysicalOrderKobo'));
  return { exchangeRate: rate, limits: { minPhysicalOrderKobo, capacityMin: CAPACITY.MIN, capacityMax: CAPACITY.MAX, capacityDefault: CAPACITY.DEFAULT }, categories: cats.map((c) => ({ _id: c._id, slug: c.slug, name: c.name, description: c.description, icon: c.icon, logo: c.logo, kind: c.kind,
    products: prods.filter((p) => p.category === c.slug).map((p) => ({ _id: p._id, slug: p.slug, name: p.name, description: p.description, icon: p.icon, logo: p.logo,
      plans: c.kind === 'PHYSICAL' ? [] : plans.filter((pl) => pl.product.equals(p._id)).map((pl) => decoratePlan(pl, p, catBySlug[p.category], rate)) })) })) };
}

// Everything a room needs from the catalogue, validated. Used for quotes AND for creating the room, so both always agree.
export async function resolvePlan(planId, capacity) {
  const plan = await CatalogPlan.findById(planId).lean(); if (!plan) throw httpError(404, 'That plan does not exist');
  const product = await CatalogProduct.findById(plan.product).lean(); const category = product && await CatalogCategory.findOne({ slug: product.category }).lean();
  const why = unavailableReason(plan, product, category); if (why) throw httpError(409, `${plan.name}: ${why}`, 'PLAN_UNAVAILABLE');
  const min = Math.max(CAPACITY.MIN, plan.minMembers || CAPACITY.MIN), max = Math.min(CAPACITY.MAX, plan.maxMembers || CAPACITY.MAX);
  if (!validCapacity(capacity, { min, max })) throw httpError(400, `Room size for ${plan.name} must be between ${min} and ${max} members`);
  const rate = await getRate(); const snap = priceSnapshot(plan, rate); const split = splitSubscription(snap.convertedKobo, capacity);
  return { plan, product, category, rate, snap, split, min, max };
}

export async function seedCatalog({ demo = false } = {}) {
  let created = 0;
  for (const c of CATEGORIES) created += (await CatalogCategory.updateOne({ slug: c.slug }, { $setOnInsert: c }, { upsert: true })).upsertedCount;
  for (const { plans = [], ...p } of PRODUCTS) {
    const r = await CatalogProduct.findOneAndUpdate({ slug: p.slug }, { $setOnInsert: p }, { upsert: true, new: true });
    if (p.logo) await CatalogProduct.updateOne({ slug: p.slug, logo: { $exists: false } }, { $set: { logo: p.logo } }); // add logos to products seeded before logos existed (never overwrites an admin's own)
    if (p.website) await CatalogProduct.updateOne({ slug: p.slug, website: { $exists: false } }, { $set: { website: p.website } });
    for (const pl of plans) {
      const { priceVerified, ...rest } = pl; const doc = { ...rest, product: r._id, priceVerified: !!priceVerified, verifiedAt: priceVerified ? new Date() : undefined, groupEligible: false };
      created += (await CatalogPlan.updateOne({ product: r._id, slug: pl.slug }, { $setOnInsert: doc }, { upsert: true })).upsertedCount;
      await CatalogPlan.updateOne({ product: r._id, slug: pl.slug, planGroup: { $exists: false } }, { $set: { planGroup: pl.planGroup } }); // plans seeded earlier get their monthly/yearly group
      if (demo) await CatalogPlan.updateOne({ product: r._id, slug: pl.slug }, { $set: { groupEligible: true, priceVerified: true, active: true, verifiedAt: new Date() } }); // LOCAL TESTING ONLY
    }
  }
  return created;
}
