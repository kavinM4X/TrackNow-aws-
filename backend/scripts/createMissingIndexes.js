/**
 * Safe, idempotent migration script to create ONLY approved missing indexes on MongoDB Atlas.
 * Does NOT drop any existing indexes and does NOT call syncIndexes().
 * Usage: node scripts/createMissingIndexes.js
 */
require('dotenv').config();
const mongoose = require('mongoose');

const APPROVED_MISSING_INDEXES = [
  { collection: 'batches', key: { userId: 1, visibleToClient: 1, date: -1 } },
  { collection: 'bookings', key: { date: -1, createdAt: -1 } },
  { collection: 'driverparties', key: { driverUserId: 1, name: 1 } },
  { collection: 'driverparties', key: { clientUserId: 1 } },
  { collection: 'driversilkentries', key: { vehicleId: 1, date: -1, createdAt: -1 } },
  { collection: 'driversilkentries', key: { partyId: 1, createdAt: -1 } },
  { collection: 'driversilkentries', key: { createdAt: -1 } },
  { collection: 'drivervehicles', key: { driverUserId: 1, status: 1, updatedAt: -1 } },
  { collection: 'drivervehicles', key: { vehicleNumber: 1 } },
  { collection: 'publicuserinvitelinks', key: { isActive: 1, expiresAt: -1 } },
  { collection: 'trackerconfigs', key: { isEnabled: 1 } },
  { collection: 'users', key: { role: 1, isActive: 1, name: 1 } },
  { collection: 'users', key: { role: 1, createdAt: -1 } },
  { collection: 'users', key: { createdAt: -1 } }
];

function normalizeKey(obj) {
  return JSON.stringify(Object.entries(obj || {}));
}

async function run() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI is not set');
    process.exit(1);
  }

  await mongoose.connect(uri, {
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: 8000
  });

  const db = mongoose.connection.db;
  const cache = new Map();
  const created = [];
  const skipped = [];

  for (const item of APPROVED_MISSING_INDEXES) {
    if (!cache.has(item.collection)) {
      const existing = await db.collection(item.collection).indexes();
      cache.set(item.collection, new Set(existing.map((i) => normalizeKey(i.key))));
    }
    const existingSet = cache.get(item.collection);
    const sig = normalizeKey(item.key);
    if (existingSet.has(sig)) {
      skipped.push({ collection: item.collection, key: item.key });
      continue;
    }

    const indexName = await db.collection(item.collection).createIndex(item.key, { background: true });
    existingSet.add(sig);
    created.push({ collection: item.collection, indexName, key: item.key });
  }

  console.log(JSON.stringify({ created, skipped }, null, 2));
  await mongoose.connection.close();
}

run().catch((err) => {
  console.error('Index creation failed:', err.message);
  process.exit(1);
});
