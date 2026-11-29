// npm run seed:catalog            -> inserts any missing starter categories/products/plans (never overwrites admin edits)
// npm run seed:catalog -- --demo  -> ALSO marks every seeded plan group-eligible + price-verified. LOCAL TESTING ONLY: in production an admin must verify each plan.
import mongoose from 'mongoose';
import { seedCatalog } from '../services/catalog.js';
const demo = process.argv.includes('--demo');
await mongoose.connect(process.env.MONGODB_URI);
if (demo) console.warn('⚠ --demo: enabling group sharing and price verification on ALL seeded plans. Do not do this in production.');
console.log(`Catalogue seeded (${await seedCatalog({ demo })} new records).`);
await mongoose.disconnect();
