import { Setting } from '../models/index.js';
import { DEFAULT_USD_NGN_RATE, MIN_PHYSICAL_ORDER_KOBO } from '../utils/pricing.js';
const defaults = { commissionRate: 10, bufferPercentage: 5, maxBufferPercentage: 10, referralReward: 50000, moderatorCapacity: 5, usdNgnRate: DEFAULT_USD_NGN_RATE, minPhysicalOrderKobo: MIN_PHYSICAL_ORDER_KOBO, subscriptionFeePercent: 0 };
export async function getSetting(key) { const s = await Setting.findOne({ key }).lean(); return s ? s.value : defaults[key]; }
