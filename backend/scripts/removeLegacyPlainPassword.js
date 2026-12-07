/**
 * Safe Migration Script: Remove legacy `plainPassword` field from `users` collection.
 *
 * Defaults to DRY-RUN mode. Pass `--execute` explicitly to apply `$unset`.
 * Never modifies `password` (bcrypt hashes), `_id`, `role`, or any other fields.
 * Never prints secrets, credentials, or personal user data.
 *
 * Usage:
 *   node scripts/removeLegacyPlainPassword.js            # Dry-run (default)
 *   node scripts/removeLegacyPlainPassword.js --execute  # Execute migration
 */
require('dotenv').config();
const mongoose = require('mongoose');

async function runMigration({
  db = null,
  execute = process.argv.includes('--execute'),
  expectedDbName = process.env.EXPECTED_DB_NAME || ''
} = {}) {
  let ownConnection = false;
  if (!db) {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      throw new Error('MONGODB_URI is not configured');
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
    const actualDbName = db.databaseName;
    if (expectedDbName && actualDbName !== expectedDbName) {
      throw new Error(
        `Safety check failed: connected to "${actualDbName}", expected "${expectedDbName}"`
      );
    }

    const users = db.collection('users');
    const totalUsers = await users.countDocuments({});
    const withPlainPassword = await users.countDocuments({ plainPassword: { $exists: true } });
    const withBcryptPassword = await users.countDocuments({ password: { $exists: true, $ne: '' } });

    const summary = {
      mode: execute ? 'EXECUTE' : 'DRY_RUN',
      database: actualDbName,
      totalUsers,
      withPlainPasswordBefore: withPlainPassword,
      withBcryptPasswordBefore: withBcryptPassword,
      modifiedCount: 0,
      withPlainPasswordAfter: withPlainPassword,
      withBcryptPasswordAfter: withBcryptPassword
    };

    if (execute && withPlainPassword > 0) {
      const res = await users.updateMany(
        { plainPassword: { $exists: true } },
        { $unset: { plainPassword: '' } }
      );
      summary.modifiedCount = res.modifiedCount || 0;
      summary.withPlainPasswordAfter = await users.countDocuments({ plainPassword: { $exists: true } });
      summary.withBcryptPasswordAfter = await users.countDocuments({ password: { $exists: true, $ne: '' } });
    }

    return summary;
  } finally {
    if (ownConnection) {
      await mongoose.connection.close();
    }
  }
}

if (require.main === module) {
  runMigration()
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
    })
    .catch((err) => {
      console.error('Migration error:', err.message);
      process.exit(1);
    });
}

module.exports = { runMigration };
