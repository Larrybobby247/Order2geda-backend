// Starter catalogue. Prices are the PROVIDER's own price in minor units (USD cents / NGN kobo). `src` says where each was read and when.
// Seeding only INSERTS what is missing: it never overwrites anything an admin has edited.
// Every plan starts with groupEligible=false: an admin must confirm the provider's terms allow group use before enabling it.
// Products with no plans are deliberate: no verified official price was available, so none is invented. Add plans in Admin > Catalogue.
const CHECKED = 'checked 28 Nov 2026';
export const CATEGORIES = [
  { slug: 'group-shopping', name: 'Group Shopping', icon: '🛍️', kind: 'PHYSICAL', sortOrder: 1, description: 'Order physical products together from Temu, AliExpress and more, and share delivery.' },
  { slug: 'ai-tools', name: 'AI Tools', icon: '🤖', sortOrder: 2, description: 'ChatGPT, Claude, Kimi and other AI subscriptions.' },
  { slug: 'entertainment', name: 'Entertainment', icon: '🎬', sortOrder: 3, description: 'Streaming and music subscriptions like Netflix and Spotify.' },
  { slug: 'vpn', name: 'VPN', icon: '🛡️', sortOrder: 4, description: 'NordVPN, ExpressVPN and other VPN services.' },
  { slug: 'adobe', name: 'Adobe Products', icon: '🎨', sortOrder: 5, description: 'Photoshop, Illustrator, Premiere Pro and Creative Cloud.' },
  { slug: 'canva', name: 'Canva', icon: '✏️', sortOrder: 6, description: 'Canva Pro and other Canva plans.' },
  { slug: 'video-editing', name: 'Video Editing', icon: '🎞️', sortOrder: 7, description: 'CapCut, Filmora and other video editors.' },
];
const P = (slug, name, currency, officialPrice, extra = {}) => ({ slug, name, currency, officialPrice, billingPeriod: 'MONTHLY', durationMonths: 1, ...extra });
export const PRODUCTS = [
  { slug: 'temu', category: 'group-shopping', name: 'Temu', icon: '🛒', sortOrder: 1 }, { slug: 'shein', category: 'group-shopping', name: 'Shein', icon: '👗', sortOrder: 2 },
  { slug: 'aliexpress', category: 'group-shopping', name: 'AliExpress', icon: '📦', sortOrder: 3 }, { slug: 'other-store', category: 'group-shopping', name: 'Other', icon: '🛍️', sortOrder: 99 },
  { slug: 'chatgpt', category: 'ai-tools', name: 'ChatGPT', icon: '💬', sortOrder: 1, plans: [
    P('go', 'ChatGPT Go', 'NGN', 700000, { sortOrder: 1, sourceNote: `Nigerian price incl. VAT read from chatgpt.com/pricing by a third party, ${CHECKED}. OpenAI's global list price is $8/month. Confirm at checkout before verifying.` }),
    P('plus', 'ChatGPT Plus', 'NGN', 3150000, { sortOrder: 2, sourceNote: `Nigerian price incl. VAT read from chatgpt.com/pricing by a third party, ${CHECKED}. OpenAI's global list price is $20/month. Confirm at checkout before verifying.` })] },
  { slug: 'claude', category: 'ai-tools', name: 'Claude', icon: '✳️', sortOrder: 2, plans: [
    P('pro', 'Claude Pro', 'USD', 2000, { sortOrder: 1, priceVerified: true, sourceNote: `claude.com/pricing: $20/month billed monthly ($200/yr if billed annually), ${CHECKED}. Individual plan: check Anthropic's terms before enabling group use.` }),
    P('pro-yearly', 'Claude Pro (yearly)', 'USD', 20000, { sortOrder: 2, planGroup: 'pro', billingPeriod: 'YEARLY', durationMonths: 12, priceVerified: true, sourceNote: `claude.com/pricing: $200 per year when billed annually, ${CHECKED}. Individual plan: check Anthropic's terms before enabling group use.` }),
    P('max-5x', 'Claude Max 5x', 'USD', 10000, { sortOrder: 3, priceVerified: true, sourceNote: `support.claude.com "What is the Max plan": $100/month, ${CHECKED}. Individual plan: check Anthropic's terms before enabling group use.` })] },
  { slug: 'kimi', category: 'ai-tools', name: 'Kimi', icon: '🌙', sortOrder: 3 },
  { slug: 'netflix', category: 'entertainment', name: 'Netflix', icon: '🎞️', sortOrder: 1, plans: [
    P('mobile', 'Netflix Mobile', 'NGN', 250000, { sortOrder: 1, priceVerified: true, sourceNote: `help.netflix.com/en/node/24926/ng: ₦2,500/month, ${CHECKED}.` }),
    P('basic', 'Netflix Basic', 'NGN', 400000, { sortOrder: 2, priceVerified: true, sourceNote: `help.netflix.com/en/node/24926/ng: ₦4,000/month, ${CHECKED}.` }),
    P('standard', 'Netflix Standard', 'NGN', 650000, { sortOrder: 3, priceVerified: true, sourceNote: `help.netflix.com/en/node/24926/ng: ₦6,500/month, ${CHECKED}.` }),
    P('premium', 'Netflix Premium', 'NGN', 850000, { sortOrder: 4, priceVerified: true, sourceNote: `help.netflix.com/en/node/24926/ng: ₦8,500/month, ${CHECKED}. Netflix limits sharing to one household.` })] },
  { slug: 'spotify', category: 'entertainment', name: 'Spotify', icon: '🎧', sortOrder: 2, plans: [
    P('duo', 'Spotify Premium Duo', 'NGN', 170000, { sortOrder: 1, active: false, maxMembers: 2, sourceNote: `Sources conflict (₦1,700 on spotify.com/ng/premium snippet; ₦2,100 on a later third-party page), ${CHECKED}. Duo is for two people at one address. Verify before enabling.` }),
    P('family', 'Spotify Premium Family', 'NGN', 200000, { sortOrder: 2, active: false, maxMembers: 6, sourceNote: `Sources conflict (₦2,000 on spotify.com/ng/premium snippet; ₦2,500 on a later third-party page), ${CHECKED}. Family is for up to 6 people at one address. Verify before enabling.` })] },
  { slug: 'nordvpn', category: 'vpn', name: 'NordVPN', icon: '🧭', sortOrder: 1 }, { slug: 'expressvpn', category: 'vpn', name: 'ExpressVPN', icon: '⚡', sortOrder: 2 },
  { slug: 'creative-cloud', category: 'adobe', name: 'Adobe Creative Cloud', icon: '☁️', sortOrder: 1, plans: [
    P('pro', 'Creative Cloud Pro', 'USD', 6999, { sortOrder: 1, priceVerified: true, sourceNote: `adobe.com individual plans: $69.99/month, annual contract billed monthly (12-month commitment), ${CHECKED}. Individual licence.` }),
    P('standard', 'Creative Cloud Standard', 'USD', 5499, { sortOrder: 2, priceVerified: true, sourceNote: `helpx.adobe.com plan changes page: $54.99/month, annual contract billed monthly, ${CHECKED}. Individual licence.` })] },
  { slug: 'photoshop', category: 'adobe', name: 'Adobe Photoshop', icon: '🖼️', sortOrder: 2 }, { slug: 'illustrator', category: 'adobe', name: 'Adobe Illustrator', icon: '✒️', sortOrder: 3 },
  { slug: 'premiere-pro', category: 'adobe', name: 'Adobe Premiere Pro', icon: '🎬', sortOrder: 4 },
  { slug: 'canva-pro', category: 'canva', name: 'Canva', icon: '✏️', sortOrder: 1, plans: [
    P('pro-monthly', 'Canva Pro (monthly)', 'USD', 1800, { sortOrder: 1, sourceNote: `US list price read from canva.com/pricing by a third party, ${CHECKED}. Canva says pricing depends on location and Pro is a one-person licence. Verify before enabling.` }),
    P('pro-yearly', 'Canva Pro (yearly)', 'USD', 18000, { sortOrder: 2, billingPeriod: 'YEARLY', durationMonths: 12, sourceNote: `US list price read from canva.com/pricing by a third party, ${CHECKED}. Verify before enabling.` })] },
  { slug: 'capcut', category: 'video-editing', name: 'CapCut', icon: '✂️', sortOrder: 1 }, { slug: 'filmora', category: 'video-editing', name: 'Filmora', icon: '🎥', sortOrder: 2 },
];

// Brand logos: the provider's own site icon (served by Google's favicon service). Admins can replace any of them with an uploaded logo.
const fav = (d) => (d.includes('/') ? `https://www.google.com/s2/favicons?sz=128&domain_url=https://${d}` : `https://www.google.com/s2/favicons?sz=128&domain=${d}`);
const SITES = { temu: 'temu.com', shein: 'shein.com', aliexpress: 'aliexpress.com', chatgpt: 'chatgpt.com', claude: 'claude.ai', kimi: 'kimi.com', netflix: 'netflix.com', spotify: 'spotify.com', nordvpn: 'nordvpn.com', expressvpn: 'expressvpn.com',
  'creative-cloud': 'adobe.com/creativecloud.html', photoshop: 'adobe.com/products/photoshop.html', illustrator: 'adobe.com/products/illustrator.html', 'premiere-pro': 'adobe.com/products/premiere.html', 'canva-pro': 'canva.com', capcut: 'capcut.com', filmora: 'filmora.wondershare.com' };
for (const p of PRODUCTS) { const d = SITES[p.slug]; if (d) { p.website = 'https://' + d.split('/')[0]; p.logo = fav(d); } for (const pl of p.plans || []) pl.planGroup = pl.planGroup || pl.slug.replace(/-(monthly|quarterly|yearly|annual)$/, ''); }
