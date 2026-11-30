// Real-database tests for the multi-category upgrade (needs a MongoDB REPLICA SET, like the other integration tests):
// TEST_MONGODB_URI=mongodb://127.0.0.1:27017/o2g_test?replicaSet=rs0 npm test
import test, { before, after } from 'node:test'; import assert from 'node:assert'; import http from 'http'; import mongoose from 'mongoose';
const base0 = process.env.TEST_MONGODB_URI; const uri = base0?.replace(/\/([^/?]+)\?/, '/$1_sub?'); const skip = !uri || !/test/.test(uri) ? 'set TEST_MONGODB_URI (db name must contain "test")' : false;
Object.assign(process.env, { JWT_SECRET: 'test-secret', CLIENT_URL: 'http://localhost:5173', PAYSTACK_SECRET_KEY: 'sk_test_x', NODE_ENV: 'test' });
let M, base, ps, server, sign, orders, subs, cat; const amounts = {}; let n = 0; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
before(async () => {
  if (skip) return; await mongoose.connect(uri); await mongoose.connection.dropDatabase();
  ps = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { res.setHeader('content-type', 'application/json'); if (req.url.includes('/initialize')) { const j = JSON.parse(b); amounts[j.reference] = j.amount; return res.end(JSON.stringify({ status: true, data: { authorization_url: 'https://paystack.test/' + j.reference } })); } const ref = decodeURIComponent(req.url.split('/verify/')[1]); res.end(JSON.stringify({ status: true, data: { status: 'success', amount: amounts[ref] } })); }); });
  await new Promise((r) => ps.listen(0, r)); process.env.PAYSTACK_BASE_URL = `http://127.0.0.1:${ps.address().port}`;
  M = await import('./models/index.js'); ({ sign } = await import('./middleware/auth.js')); orders = await import('./services/orderService.js'); subs = await import('./services/subscriptionService.js'); cat = await import('./services/catalog.js');
  const { app } = await import('./app.js'); server = http.createServer(app); await new Promise((r) => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}/api`; await cat.seedCatalog({ demo: true });
});
after(async () => { if (skip) return; server.close(); ps.close(); await mongoose.disconnect(); });
const mk = async (name, role = 'CUSTOMER') => { const u = await M.User.create({ fullName: name, email: `${name}${++n}@t.com`, passwordHash: 'x', referralCode: `S${n}`, role, emailVerified: true }); return { u, t: sign(u) }; };
const call = async (method, path, t, body) => { const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(t && { authorization: 'Bearer ' + t }) }, body: body && JSON.stringify(body) }); return { s: r.status, j: await r.json().catch(() => ({})) }; };
const planId = async (slug, product) => String((await M.CatalogPlan.findOne({ slug, product: (await M.CatalogProduct.findOne({ slug: product }))._id }))._id);
const payFull = async (user, roomId) => { const r = await call('POST', `/subscriptions/rooms/${roomId}/pay`, user.t, { acceptPolicies: true }); assert.equal(r.s, 200, JSON.stringify(r.j)); await orders.markPaid(r.j.reference, amounts[r.j.reference]); return r.j.reference; };
test('catalogue is backend-driven; prices are converted once; unverified or ineligible plans cannot open rooms', { skip }, async () => {
  const a = await mk('cat'); const c = await call('GET', '/catalog', a.t); assert.equal(c.j.exchangeRate, 1500); assert.ok(c.j.categories.length >= 7); const claudeAll = c.j.categories.find((x) => x.slug === 'ai-tools').products.find((p) => p.slug === 'claude'); assert.ok(claudeAll.logo); assert.deepEqual(claudeAll.plans.filter((p) => p.planGroup === 'pro').map((p) => p.billingPeriod).sort(), ['MONTHLY', 'YEARLY']); // monthly and yearly variants of one plan share a group, so the creator can pick the period
  const claude = c.j.categories.find((x) => x.slug === 'ai-tools').products.find((p) => p.slug === 'claude').plans.find((p) => p.slug === 'pro'); assert.equal(claude.convertedKobo, 3000000); const nf = c.j.categories.find((x) => x.slug === 'entertainment').products.find((p) => p.slug === 'netflix').plans.find((p) => p.slug === 'basic'); assert.equal(nf.convertedKobo, 400000);
  await M.CatalogPlan.updateOne({ _id: claude._id }, { groupEligible: false }); const r = await call('POST', '/rooms', a.t, { roomType: 'SUBSCRIPTION', planId: claude._id, capacity: 5, visibility: 'PUBLIC' }); assert.equal(r.s, 409); assert.equal(r.j.code, 'PLAN_UNAVAILABLE');
  await M.CatalogPlan.updateOne({ _id: claude._id }, { groupEligible: true, priceVerified: false }); assert.equal((await call('POST', '/rooms', a.t, { roomType: 'SUBSCRIPTION', planId: claude._id, capacity: 5, visibility: 'PUBLIC' })).s, 409); await M.CatalogPlan.updateOne({ _id: claude._id }, { priceVerified: true });
});
test('subscription room: price comes from the catalogue, client-sent prices are ignored, capacity 2..10, snapshot survives price changes', { skip }, async () => {
  const a = await mk('owner'); const id = await planId('pro', 'claude');
  for (const capacity of [1, 11]) assert.equal((await call('POST', '/rooms', a.t, { roomType: 'SUBSCRIPTION', planId: id, capacity, visibility: 'PUBLIC' })).s, 400);
  const r = await call('POST', '/rooms', a.t, { roomType: 'SUBSCRIPTION', planId: id, capacity: 10, visibility: 'PUBLIC', targetAmount: 1, price: 1, subscription: { totalKobo: 1 } }); assert.equal(r.s, 201);
  const room = await M.Room.findById(r.j.room._id); assert.equal(room.roomType, 'SUBSCRIPTION'); assert.equal(room.subscription.totalKobo, 3000000); assert.equal(room.subscription.perMemberKobo, 300000); assert.equal(room.targetAmount, 3000000); assert.deepEqual([room.subscription.price.currency, room.subscription.price.exchangeRate], ['USD', 1500]);
  await M.CatalogPlan.updateOne({ _id: id }, { officialPrice: 9900 }); await M.Setting.findOneAndUpdate({ key: 'usdNgnRate' }, { value: 2000 }, { upsert: true }); assert.equal((await M.Room.findById(room._id)).subscription.perMemberKobo, 300000); // existing commitments do not move
  const r2 = await call('POST', '/rooms', a.t, { roomType: 'SUBSCRIPTION', planId: id, capacity: 10, visibility: 'PUBLIC' }); assert.equal((await M.Room.findById(r2.j.room._id)).subscription.totalKobo, 19800000); // a new room uses the new price and rate
  await M.CatalogPlan.updateOne({ _id: id }, { officialPrice: 2000 }); await M.Setting.deleteOne({ key: 'usdNgnRate' });
});
test('capacity: creator counts, last seat is atomic, full rooms refuse members, legacy rooms stay uncapped', { skip }, async () => {
  const a = await mk('cap'); const id = await planId('standard', 'netflix'); const { s, j } = await call('POST', '/rooms', a.t, { roomType: 'SUBSCRIPTION', planId: id, capacity: 3, visibility: 'PUBLIC' }); assert.equal(s, 201); const rid = j.room._id;
  const [b, c, d] = await Promise.all(['b', 'c', 'd'].map(mk)); const res = await Promise.all([b, c, d].map((x) => call('POST', `/rooms/${rid}/join`, x.t))); assert.equal(res.filter((x) => x.s === 200).length, 2); assert.equal(res.filter((x) => x.s === 409).length, 1); assert.equal((await M.Room.findById(rid)).participants.length, 3);
  assert.equal((await call('POST', `/rooms/${rid}/join`, b.t)).s, 200); // an existing member re-joining is harmless
  const legacy = await M.Room.create({ name: 'legacy', shoppingPlatform: 'Temu', creator: a.u._id, targetAmount: 1000, closingThreshold: 1050, participants: [a.u._id] }); assert.equal(legacy.roomType, 'PHYSICAL'); assert.equal(legacy.capacity, undefined); for (let i = 0; i < 12; i++) assert.equal((await call('POST', `/rooms/${legacy._id}/join`, (await mk('l' + i)).t)).s, 200);
});
test('physical rooms: ₦20,000 minimum (delivery excluded), default capacity 10, delivery config stored', { skip }, async () => {
  const a = await mk('phys'); const body = { name: 'Temu haul', shoppingPlatform: 'Temu', visibility: 'PUBLIC', state: 'Lagos', area: 'Yaba' };
  const low = await call('POST', '/rooms', a.t, { ...body, targetAmount: 1999999 }); assert.equal(low.s, 400); assert.equal(low.j.code, 'MIN_ORDER');
  const ok = await call('POST', '/rooms', a.t, { ...body, targetAmount: 2000000, delivery: { method: 'PROPORTIONAL', estimatedFee: 500000 } }); assert.equal(ok.s, 201); assert.equal(ok.j.room.capacity, 10);
  assert.deepEqual([ok.j.room.delivery.method, ok.j.room.delivery.estimatedFee, ok.j.room.delivery.feeStatus], ['EQUAL', 0, 'ESTIMATED']); // delivery settings sent at creation are ignored; the creator cannot set them here
  assert.equal((await call('POST', '/rooms', a.t, { ...body, targetAmount: 2000000, capacity: 11 })).s, 400); assert.equal((await call('POST', '/rooms', a.t, { ...body, targetAmount: 2000000, capacity: 1 })).s, 400);
});
test('contributions: verified payments only, duplicates counted once, part payments, no overpay, funding closes the room but does not claim purchase', { skip }, async () => {
  const a = await mk('fa'), b = await mk('fb'); const id = await planId('basic', 'netflix'); const r = await call('POST', '/rooms', a.t, { roomType: 'SUBSCRIPTION', planId: id, capacity: 2, visibility: 'PUBLIC' }); const rid = r.j.room._id; await call('POST', `/rooms/${rid}/join`, b.t);
  assert.equal((await call('POST', `/subscriptions/rooms/${rid}/pay`, a.t, {})).s, 400); // policies
  const p1 = await call('POST', `/subscriptions/rooms/${rid}/pay`, a.t, { acceptPolicies: true, amountKobo: 50000 }); assert.equal(p1.j.contributionKobo, 50000); let sum = await call('GET', `/subscriptions/rooms/${rid}`, a.t); assert.equal(sum.j.raisedKobo, 0); // pending money is not counted
  await orders.markPaid(p1.j.reference, 50000); await orders.markPaid(p1.j.reference, 50000); sum = await call('GET', `/subscriptions/rooms/${rid}`, a.t); assert.equal(sum.j.raisedKobo, 50000); assert.equal(sum.j.me.status, 'PARTIALLY_PAID'); // duplicate confirmation counted once
  assert.equal((await call('POST', `/subscriptions/rooms/${rid}/pay`, a.t, { acceptPolicies: true, amountKobo: 999999 })).s, 400);
  await payFull(a, rid); await payFull(b, rid); await sleep(300); const room = await M.Room.findById(rid); sum = await call('GET', `/subscriptions/rooms/${rid}`, b.t);
  assert.equal(room.acceptedProductTotal, 400000); assert.equal(sum.j.raisedKobo, 400000); assert.equal(room.status, 'CLOSED'); assert.equal(room.subscription.purchaseStatus, 'FUNDED'); assert.equal(sum.j.paidCount, 2);
  assert.equal((await call('POST', `/subscriptions/rooms/${rid}/pay`, b.t, { acceptPolicies: true })).s, 409); // already paid in full / no longer collecting
  const mod = await mk('mod', 'MODERATOR'); await M.Room.updateOne({ _id: rid }, { assignedModerator: mod.u._id });
  assert.equal((await call('POST', `/subscriptions/rooms/${rid}/purchase-status`, a.t, { status: 'PURCHASED', note: 'x' })).s, 403); assert.equal((await call('POST', `/subscriptions/rooms/${rid}/purchase-status`, mod.t, { status: 'ACTIVATED' })).s, 409); // no skipping steps
  assert.equal((await call('POST', `/subscriptions/rooms/${rid}/purchase-status`, mod.t, { status: 'PURCHASED', note: 'REF123' })).s, 200); assert.equal((await call('POST', `/subscriptions/rooms/${rid}/purchase-status`, mod.t, { status: 'ACTIVATED' })).s, 200); assert.equal((await M.Room.findById(rid)).status, 'COMPLETED');
});
test('a payment that races past the member share is flagged for refund, never counted; late payments after cancellation too', { skip }, async () => {
  const a = await mk('ra'); const id = await planId('mobile', 'netflix'); const r = await call('POST', '/rooms', a.t, { roomType: 'SUBSCRIPTION', planId: id, capacity: 2, visibility: 'PUBLIC' }); const rid = r.j.room._id; const c = await M.SubscriptionContribution.create({ room: rid, member: a.u._id, requiredKobo: 125000 });
  const mkPay = async (amt) => { const ref = 'X' + ++n; await M.Payment.create({ kind: 'SUBSCRIPTION', customer: a.u._id, room: rid, contribution: c._id, providerReference: ref, amount: amt }); return ref; };
  const [p1, p2] = [await mkPay(125000), await mkPay(125000)]; await Promise.all([orders.markPaid(p1, 125000), orders.markPaid(p2, 125000)]);
  const after = await M.SubscriptionContribution.findById(c._id); assert.equal(after.paidKobo, 125000); assert.equal(after.unappliedKobo, 125000); assert.equal(after.refundDue, true); assert.equal((await M.Room.findById(rid)).acceptedProductTotal, 125000);
  await M.Room.updateOne({ _id: rid }, { status: 'CANCELLED' }); await orders.markPaid(await mkPay(1000), 1000); assert.equal((await M.SubscriptionContribution.findById(c._id)).unappliedKobo, 126000);
  const admin = await mk('adm', 'ADMIN'); const ref = await call('POST', `/admin/subscriptions/contributions/${c._id}/refund`, admin.t, { transferReference: 'TRF-1' }); assert.equal(ref.s, 200); assert.equal(ref.j.refundedKobo, 251000);
  const done = await M.SubscriptionContribution.findById(c._id); assert.deepEqual([done.paidKobo, done.unappliedKobo, done.status], [0, 0, 'REFUNDED']); assert.equal((await M.Room.findById(rid)).acceptedProductTotal, 0);
});
test('subscription rooms reject product adding, product payments and shipping; no delivery data exists for them', { skip }, async () => {
  const a = await mk('np'); const id = await planId('basic', 'netflix'); const r = await call('POST', '/rooms', a.t, { roomType: 'SUBSCRIPTION', planId: id, capacity: 2, visibility: 'PUBLIC' }); const rid = r.j.room._id;
  assert.equal((await call('POST', `/rooms/${rid}/products`, a.t, { items: [{ name: 'x', price: 100, quantity: 1 }] })).s, 409); assert.equal((await call('POST', `/orders/room/${rid}/pay`, a.t, { acceptPolicies: true })).s, 409);
  assert.equal((await call('GET', `/rooms/${rid}/delivery`, a.t)).s, 409); assert.equal((await call('PUT', `/rooms/${rid}/delivery`, a.t, { feeKobo: 1000 })).s, 409); assert.equal((await M.Room.findById(rid)).delivery?.method, undefined);
});
test('delivery: equal and proportional shares, estimate vs confirmed, permissions', { skip }, async () => {
  const a = await mk('da'), b = await mk('db'), mod = await mk('dm', 'MODERATOR'), x = await mk('stranger'); const body = { name: 'Delivery room', shoppingPlatform: 'Temu', visibility: 'PUBLIC', state: 'Lagos', area: 'Yaba', targetAmount: 10000000 };
  const rid = (await call('POST', '/rooms', a.t, body)).j.room._id; await call('POST', `/rooms/${rid}/join`, b.t); await M.Room.updateOne({ _id: rid }, { assignedModerator: mod.u._id }); assert.equal((await call('PUT', `/rooms/${rid}/delivery`, a.t, { method: 'PROPORTIONAL', feeKobo: 2000000 })).s, 403); // the creator cannot set delivery settings
  assert.equal((await call('PUT', `/rooms/${rid}/delivery`, mod.t, { method: 'PROPORTIONAL', feeKobo: 2000000 })).s, 200); // the moderator does
  await call('POST', `/rooms/${rid}/products`, a.t, { items: [{ name: 'A', price: 5000000, quantity: 1 }] }); await call('POST', `/rooms/${rid}/products`, b.t, { items: [{ name: 'B', price: 1500000, quantity: 2 }] });
  let d = await call('GET', `/rooms/${rid}/delivery`, a.t); assert.equal(d.j.feeStatus, 'ESTIMATED'); assert.deepEqual(d.j.members.map((m) => m.shareKobo).sort((p, q) => p - q), [750000, 1250000]); // 30k:50k of ₦20,000
  assert.equal((await call('PUT', `/rooms/${rid}/delivery`, mod.t, { method: 'EQUAL' })).s, 200); d = await call('GET', `/rooms/${rid}/delivery`, b.t); assert.deepEqual(d.j.members.map((m) => m.shareKobo), [1000000, 1000000]);
  assert.equal((await call('PUT', `/rooms/${rid}/delivery`, b.t, { feeKobo: 1 })).s, 403); assert.equal((await call('GET', `/rooms/${rid}/delivery`, x.t)).s, 403);
  assert.equal((await call('PUT', `/rooms/${rid}/delivery`, mod.t, { feeKobo: 3000000, confirm: true })).s, 200); d = await call('GET', `/rooms/${rid}/delivery`, a.t); assert.equal(d.j.feeStatus, 'CONFIRMED'); assert.equal(d.j.totalFeeKobo, 3000000); assert.equal((await call('PUT', `/rooms/${rid}/delivery`, mod.t, { feeKobo: 5 })).s, 409); // estimates cannot overwrite a confirmed fee
  const adm = await mk('dadm', 'ADMIN'); assert.equal((await call('POST', `/admin/delivery/rooms/${rid}/verify`, mod.t)).s, 403); assert.equal((await call('POST', `/admin/delivery/rooms/${rid}/verify`, adm.t)).s, 200); assert.equal((await call('GET', `/rooms/${rid}/delivery`, a.t)).j.verified, true);
  await call('PUT', `/rooms/${rid}/delivery`, mod.t, { feeKobo: 3500000, confirm: true }); assert.equal((await call('GET', `/rooms/${rid}/delivery`, a.t)).j.verified, false); // a moderator change needs re-verification
  assert.ok((await M.Notification.countDocuments({ recipient: b.u._id, type: 'delivery' })) >= 1);
});
test('communication is separate from ordering; only the room moderator pins/unpins and toggles chat', { skip }, async () => {
  const a = await mk('ca'), mod = await mk('cm', 'MODERATOR'), other = await mk('om', 'MODERATOR'); const rid = (await call('POST', '/rooms', a.t, { name: 'Chat room', shoppingPlatform: 'Temu', visibility: 'PUBLIC', state: 'Lagos', area: 'Yaba', targetAmount: 2000000 })).j.room._id; await M.Room.updateOne({ _id: rid }, { assignedModerator: mod.u._id, status: 'CLOSED' });
  const m = await M.Message.create({ room: rid, sender: a.u._id, content: 'where is my order?' });
  assert.equal((await call('POST', `/messages/${m._id}/pin`, a.t)).s, 403); assert.equal((await call('POST', `/messages/${m._id}/pin`, other.t)).s, 403); assert.equal((await call('POST', `/messages/${m._id}/pin`, mod.t)).j.pinned, true);
  assert.equal((await call('GET', `/messages/room/${rid}/pinned`, a.t)).j.length, 1); assert.equal((await call('POST', `/messages/${m._id}/unpin`, a.t)).s, 403); assert.equal((await call('POST', `/messages/${m._id}/unpin`, mod.t)).j.pinned, false);
  assert.equal((await call('GET', `/rooms/${rid}/messages`, a.t)).s, 200); // ordering closed: history still readable
  assert.equal((await call('POST', `/rooms/${rid}/join`, (await mk('late')).t)).s, 409); // ...but nobody new can join
  assert.equal((await call('POST', `/rooms/${rid}/communication`, a.t, { status: 'CLOSED' })).s, 403); assert.equal((await call('POST', `/rooms/${rid}/communication`, mod.t, { status: 'CLOSED' })).j.communicationStatus, 'CLOSED'); assert.equal((await M.Room.findById(rid)).status, 'CLOSED');
});
test('admin catalogue: members cannot edit; price change un-verifies; rate is validated', { skip }, async () => {
  const a = await mk('mem'), adm = await mk('cadm', 'ADMIN'); const id = await planId('pro', 'claude'); assert.equal((await call('PATCH', `/admin/catalog/plans/${id}`, a.t, { officialPrice: 1 })).s, 403);
  const up = await call('PATCH', `/admin/catalog/plans/${id}`, adm.t, { officialPrice: 2100 }); assert.equal(up.j.priceVerified, false); assert.equal((await call('PATCH', `/admin/catalog/plans/${id}`, adm.t, { officialPrice: 2000, priceVerified: true })).j.priceVerified, true);
  assert.equal((await call('PUT', '/admin/catalog/rate', adm.t, { rate: -5 })).s, 400); assert.equal((await call('PUT', '/admin/catalog/rate', adm.t, { rate: 1600 })).s, 200); assert.equal((await call('GET', '/catalog', a.t)).j.exchangeRate, 1600); await call('PUT', '/admin/catalog/rate', adm.t, { rate: 1500 });
});
