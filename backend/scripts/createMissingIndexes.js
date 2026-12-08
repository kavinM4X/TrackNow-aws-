/**
 * Safe, idempotent migration script to create ONLY approved missing indexes on MongoDB Atlas.
 * Does NOT drop any existing indexes, does NOT call syncIndexes(), and never modifies records.
 *
 * Usage:
 *   node scripts/createMissingIndexes.js             # Create missing indexes
 *   node scripts/createMissingIndexes.js --dry-run   # Report missing indexes without creating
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
  { collection: 'users', key: { createdAt: -1 } },

  // Master Authenticator security collections
  { collection: 'mastertotpreplays', key: { key: 1 }, options: { unique: true } },
  { collection: 'mastertotpreplays', key: { expiresAt: 1 }, options: { expireAfterSeconds: 0 } },
  { collection: 'masterauthchallenges', key: { userId: 1 } },
  { collection: 'masterauthchallenges', key: { challenge: 1 }, options: { unique: true } },
  { collection: 'masterauthchallenges', key: { expiresAt: 1 }, options: { expireAfterSeconds: 0 } },
  { collection: 'masterauthenticatordevices', key: { deviceId: 1 }, options: { unique: true } },
  { collection: 'masterauthenticatordevices', key: { userId: 1, isActive: 1 } },
  { collection: 'masterauthenticatordevices', key: { userId: 1, enrolledAt: -1 } },
  { collection: 'masterwebauthncredentials', key: { userId: 1 } },
  { collection: 'masterwebauthncredentials', key: { credentialID: 1 }, options: { unique: true } }
];

function normalizeKey(obj) {
  return JSON.stringify(Object.entries(obj || {}));
}

function isCompatibleIndex(existing, desiredOptions = {}) {
  const sameUnique = Boolean(existing.unique) === Boolean(desiredOptions.unique);
  const existingTtl = existing.expireAfterSeconds ?? null;
  const desiredTtl = desiredOptions.expireAfterSeconds ?? null;
  return sameUnique && existingTtl === desiredTtl;
}

async function listCollectionIndexes(collection) {
  if (typeof collection.listIndexes === 'function') {
    return collection.listIndexes().toArray();
  }
  return collection.indexes();
}

async function createMissingIndexes({
  db = null,
  dryRun = process.argv.includes('--dry-run')
} = {}) {
  let ownConnection = false;
  if (!db) {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      throw new Error('MONGODB_URI is not set');
    }
    await mongoose.connect(uri, {
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 8000
    });
    db = mongoose.connection.db;
    ownConnection = true;
  }

  try {
    const cache = new Map();
    const created = [];
    const wouldCreate = [];
    const skipped = [];
    const incompatible = [];
    const errors = [];

    for (const item of APPROVED_MISSING_INDEXES) {
      if (!cache.has(item.collection)) {
        let existing = [];
        try {
          existing = await listCollectionIndexes(db.collection(item.collection));
        } catch (err) {
          if (err.codeName !== 'NamespaceNotFound' && err.code !== 26) {
            throw err;
          }
        }
        const byKey = new Map();
        for (const idx of existing) {
          if (idx?.key) byKey.set(normalizeKey(idx.key), idx);
        }
        cache.set(item.collection, byKey);
      }

      const existingMap = cache.get(item.collection);
      const sig = normalizeKey(item.key);
      const existingIdx = existingMap.get(sig);
      const desiredOptions = item.options || {};

      if (existingIdx) {
        if (isCompatibleIndex(existingIdx, desiredOptions)) {
          skipped.push({ collection: item.collection, name: existingIdx.name, key: item.key });
        } else {
          incompatible.push({
            collection: item.collection,
            key: item.key,
            existing: {
              name: existingIdx.name,
              unique: Boolean(existingIdx.unique),
              expireAfterSeconds: existingIdx.expireAfterSeconds ?? null
            },
            desired: {
              unique: Boolean(desiredOptions.unique),
              expireAfterSeconds: desiredOptions.expireAfterSeconds ?? null
            }
          });
        }
        continue;
      }

      const indexOptions = { background: true, ...desiredOptions };
      if (dryRun) {
        wouldCreate.push({ collection: item.collection, key: item.key, options: indexOptions });
        continue;
      }

      try {
        const indexName = await db.collection(item.collection).createIndex(item.key, indexOptions);
        existingMap.set(sig, { name: indexName, key: item.key, ...indexOptions });
        created.push({ collection: item.collection, indexName, key: item.key, options: indexOptions });
      } catch (err) {
        const isDuplicateKey = err.code === 11000;
        errors.push({
          collection: item.collection,
          key: item.key,
          options: indexOptions,
          code: err.code ?? null,
          reason: isDuplicateKey
            ? `Duplicate key violation prevents creating unique index (${err.message}). Resolve duplicate documents manually before retrying.`
            : err.message
        });
      }
    }

    return {
      mode: dryRun ? 'DRY_RUN' : 'EXECUTE',
      ...(dryRun ? { wouldCreate } : { created }),
      skipped,
      incompatible,
      errors
    };
  } finally {
    if (ownConnection) {
      await mongoose.connection.close();
    }
  }
}

if (require.main === module) {
  createMissingIndexes()
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      if (result.errors.length > 0) process.exit(1);
    })
    .catch((err) => {
      console.error('Index creation failed:', err.message);
      process.exit(1);
    });
}

module.exports = { APPROVED_MISSING_INDEXES, createMissingIndexes };
