/**
 * Seeds or updates the ordinary admin user in MongoDB.
 * Requires ADMIN_PHONE and ADMIN_PASSWORD environment variables (no hardcoded defaults).
 * Preserves any existing Master Admin account without modifying its password, role, or profile.
 */
const mongoose = require('mongoose');
const User = require('./models/User');
const { normalizePhone } = require('./utils/phone');
require('dotenv').config();

const seedAdmin = async ({ connect = true } = {}) => {
  const adminPhone = process.env.ADMIN_PHONE;
  const adminPassword = process.env.ADMIN_PASSWORD;

  if (!adminPhone || !adminPassword) {
    throw new Error('ADMIN_PHONE and ADMIN_PASSWORD environment variables are required');
  }

  const legacyPhones = (process.env.ADMIN_LEGACY_PHONES || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

  if (connect) {
    if (!process.env.MONGODB_URI) {
      throw new Error('MONGODB_URI environment variable is required');
    }
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('MongoDB Connected');
  }

  const phone = normalizePhone(adminPhone);
  let admin = await User.findOne({ phone });

  if (!admin) {
    for (const legacy of legacyPhones) {
      const old = await User.findOne({ phone: normalizePhone(legacy) });
      if (old && old.role !== 'master_admin' && old.email !== 'masteradmin@tracknow.com') {
        old.phone = phone;
        old.role = 'admin';
        old.isActive = true;
        old.password = adminPassword;
        await old.save();
        admin = old;
        console.log('Migrated legacy admin phone');
        break;
      }
    }
  }

  if (admin) {
    if (admin.role !== 'master_admin' && admin.email !== 'masteradmin@tracknow.com') {
      admin.name = admin.name || 'Admin User';
      admin.email = admin.email || 'admin@tracknow.com';
      admin.role = 'admin';
      admin.isActive = true;
      admin.password = adminPassword;
      await admin.save();
      console.log('Admin user updated');
    }
  } else {
    admin = await User.create({
      name: 'Admin User',
      email: 'admin@tracknow.com',
      phone,
      password: adminPassword,
      role: 'admin',
      isActive: true
    });
    console.log('Admin user created');
  }

  // Preserve existing Master Admin account completely (never reset password, change role, or duplicate)
  const existingMaster = await User.findOne({
    $or: [{ role: 'master_admin' }, { email: 'masteradmin@tracknow.com' }]
  });
  if (existingMaster) {
    console.log('Existing Master Admin account preserved (not modified)');
  } else {
    console.log('No Master Admin account found; provision separately without hardcoded credentials');
  }

  if (connect) {
    await mongoose.connection.close();
  }
};

if (require.main === module) {
  seedAdmin()
    .then(() => process.exit(0))
    .catch((error) => {
      console.error('Error seeding admin:', error.message);
      process.exit(1);
    });
}

module.exports = { seedAdmin };
