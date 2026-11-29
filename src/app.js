import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import auth from './routes/auth.js';
import rooms from './routes/rooms.js';
import orders from './routes/orders.js';
import admin from './routes/admin.js';
import moderator from './routes/moderator.js';
import me from './routes/me.js';
import messages from './routes/messages.js';
import uploads from './routes/uploads.js';
import mongoose from 'mongoose';
import { metricsMiddleware } from './services/metrics.js';
import publicRoutes from './routes/public.js';
import shipping from './routes/shipping.js';
import geo from './routes/geo.js';
import webhook from './routes/webhook.js';
import catalog from './routes/catalog.js';
import subscriptions from './routes/subscriptions.js';
import adminCatalog from './routes/adminCatalog.js';
const sentry = process.env.SENTRY_DSN ? await import('@sentry/node').then((m) => (m.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 0.1, sendDefaultPii: false }), m)).catch(() => null) : null;
export const app = express();
app.set('trust proxy', 1); // correct client IPs for rate limiting behind Render/Railway/Nginx
app.use(metricsMiddleware); app.use(helmet()); app.use(cors({ origin: process.env.CLIENT_URL, credentials: true }));
app.use('/api/webhooks', express.raw({ type: '*/*' }), webhook);
app.use(express.json({ limit: '1mb' }));
app.use('/api', rateLimit({ windowMs: 60000, limit: 300 }));
app.use('/api/auth', rateLimit({ windowMs: 60000, limit: 20 }), auth);
app.use('/api/public', publicRoutes); app.use('/api/shipping', shipping); app.use('/api/geo', geo); app.use('/api/me', me); app.use('/api/messages', messages); app.use('/api/uploads', uploads); app.use('/api/rooms', rooms); app.use('/api/orders', orders); app.use('/api/catalog', catalog); app.use('/api/subscriptions', subscriptions); app.use('/api/admin', admin); app.use('/api/admin', adminCatalog); app.use('/api/moderator', moderator);
app.get('/health', (_, res) => (mongoose.connection.readyState === 1 ? res.json({ ok: true }) : res.status(503).json({ ok: false })));
app.use((err, req, res, _n) => {
  if (err.name === 'ZodError') return res.status(400).json({ error: 'Validation failed', details: err.issues });
  if (err.code === 11000) return res.status(409).json({ error: 'Duplicate' });
  if (!err.status) { console.error(err); sentry?.captureException(err); }
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error', code: err.appCode, ...(err.extra || {}) });
});
