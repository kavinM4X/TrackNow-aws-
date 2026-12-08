/**
 * Safe, one-time migration script to promote the existing Master Admin account
 * (`masteradmin@tracknow.com`) from `admin` to `master_admin`.
 *
 * Updates ONLY the `role` field via atomic `updateOne` ($set: { role: 'master_admin' }),
 * preserving _id, password hash, email, name, profile, and all other fields.
 *
 * Usage:
 *   node scripts/migrateMasterAdminRole.js --dry-run   # Verify account & preview without writing
 *   node scripts/migrateMasterAdminRole.js             # Perform role migration
 */
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const mongoose = require('mongoose');
const User = require('../models/User');

const MASTER_ADMIN_EMAIL = 'masteradmin@tracknow.com';
const EXPECTED_CURRENT_ROLE = 'admin';
const TARGET_ROLE = 'master_admin';

async function migrateMasterAdminRole({
  dryRun = process.argv.includes('--dry-run'),
  connect = true,
  userModel = User
} = {}) {
  let ownConnection = false;

  if (connect) {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      throw new Error('MONGODB_URI environment variable is required');
    }
    await mongoose.connect(uri, {
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 8000
    });
    ownConnection = true;
  }

  try {
    const query = userModel.find({ email: MASTER_ADMIN_EMAIL });
    const matches =
      query && typeof query.select === 'function'
        ? await query.select('_id name email role isActive').lean()
        : await query;

    if (!Array.isArray(matches) || matches.length === 0) {
      throw new Error(`Master Admin account not found for email ${MASTER_ADMIN_EMAIL}`);
    }

    if (matches.length > 1) {
      throw new Error(
        `Ambiguous Master Admin accounts (${matches.length}) found for email ${MASTER_ADMIN_EMAIL}; refusing to migrate`
      );
    }

    const account = matches[0];

    if (account.isActive !== true) {
      throw new Error(`Master Admin account (${account._id}) is inactive; refusing to migrate`);
    }

    if (account.role === TARGET_ROLE) {
      return {
        mode: dryRun ? 'DRY_RUN' : 'EXECUTE',
        status: 'ALREADY_MIGRATED',
        changed: false,
        account: {
          id: String(account._id),
          email: account.email,
          role: account.role,
          isActive: account.isActive
        }
      };
    }

    if (account.role !== EXPECTED_CURRENT_ROLE) {
      throw new Error(
        `Unexpected role "${account.role}" for ${MASTER_ADMIN_EMAIL}; expected "${EXPECTED_CURRENT_ROLE}"`
      );
    }

    if (dryRun) {
      return {
        mode: 'DRY_RUN',
        status: 'WOULD_MIGRATE',
        changed: false,
        account: {
          id: String(account._id),
          email: account.email,
          currentRole: account.role,
          targetRole: TARGET_ROLE,
          isActive: account.isActive
        }
      };
    }

    const updateResult = await userModel.updateOne(
      {
        _id: account._id,
        email: MASTER_ADMIN_EMAIL,
        role: EXPECTED_CURRENT_ROLE,
        isActive: true
      },
      {
        $set: { role: TARGET_ROLE }
      }
    );

    if (!updateResult || updateResult.matchedCount !== 1 || updateResult.modifiedCount !== 1) {
      throw new Error(
        `Atomic role update failed for ${MASTER_ADMIN_EMAIL} (matchedCount=${updateResult?.matchedCount ?? 0}, modifiedCount=${updateResult?.modifiedCount ?? 0})`
      );
    }

    return {
      mode: 'EXECUTE',
      status: 'MIGRATED',
      changed: true,
      account: {
        id: String(account._id),
        email: account.email,
        previousRole: EXPECTED_CURRENT_ROLE,
        role: TARGET_ROLE,
        isActive: account.isActive
      }
    };
  } finally {
    if (ownConnection) {
      await mongoose.connection.close();
    }
  }
}

if (require.main === module) {
  migrateMasterAdminRole()
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Master Admin role migration failed:', err.message);
      process.exit(1);
    });
}

module.exports = {
  MASTER_ADMIN_EMAIL,
  EXPECTED_CURRENT_ROLE,
  TARGET_ROLE,
  migrateMasterAdminRole
};
