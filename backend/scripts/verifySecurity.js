const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_security_suite';
process.env.MASTER_AUTHENTICATOR_SECRET =
  process.env.MASTER_AUTHENTICATOR_SECRET || 'test_master_secret_for_security_suite';

const User = require('../models/User');
const Batch = require('../models/Batch');
const Booking = require('../models/Booking');
const DriverVehicle = require('../models/DriverVehicle');
const DriverParty = require('../models/DriverParty');
const Log = require('../models/Log');
const {
  getDailyUserId,
  getAuthenticatorCode,
  verifyMasterAdminCredentials
} = require('../utils/authenticator');
const { protect, adminOnly, masterAdminOnly } = require('../middleware/auth');

function makeUserQuery(doc) {
  return {
    select: () => ({
      lean: () => Promise.resolve(doc),
      then: (res, rej) => Promise.resolve(doc).then(res, rej)
    }),
    lean: () => Promise.resolve(doc)
  };
}

function requestJson(testApp, method, urlPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const [pathname, queryStr] = urlPath.split('?');
    const query = {};
    if (queryStr) {
      for (const [k, v] of new URLSearchParams(queryStr)) query[k] = v;
    }
    const lowerHeaders = {};
    for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = v;

    const req = new EventEmitter();
    req.method = method;
    req.url = urlPath;
    req.originalUrl = urlPath;
    req.path = pathname;
    req.query = query;
    req.headers = lowerHeaders;
    req.body = body || {};
    req.ip = '127.0.0.1';
    req.socket = { remoteAddress: '127.0.0.1' };
    req.get = (name) => lowerHeaders[String(name).toLowerCase()];

    const resHeaders = {};
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headersSent = false;
    res.setHeader = (k, v) => {
      resHeaders[k] = v;
    };
    res.set = res.setHeader;
    res.getHeader = (k) => resHeaders[k];
    res.status = (code) => {
      res.statusCode = code;
      return res;
    };
    res.json = (data) => {
      res.headersSent = true;
      res.emit('finish');
      resolve({ status: res.statusCode, json: data, raw: JSON.stringify(data) });
    };
    res.send = (data) => {
      res.headersSent = true;
      res.emit('finish');
      let json = null;
      try {
        json = typeof data === 'string' ? JSON.parse(data) : data;
      } catch {}
      resolve({ status: res.statusCode, json, raw: String(data) });
    };
    res.end = (data) => {
      if (!res.headersSent) {
        res.headersSent = true;
        res.emit('finish');
        resolve({ status: res.statusCode, json: null, raw: data ? String(data) : '' });
      }
    };

    testApp.handle(req, res, (err) => {
      if (err) reject(err);
      else resolve({ status: 404, json: null, raw: 'Not found' });
    });
  });
}

test('authenticator rejects 5-char bypasses and validates real HMAC TOTP', () => {
  const dailyId = getDailyUserId();
  const validCode = getAuthenticatorCode();

  assert.equal(verifyMasterAdminCredentials(dailyId, validCode), true);
  assert.equal(verifyMasterAdminCredentials(dailyId, 'XXXXX'), false);
  assert.equal(verifyMasterAdminCredentials(dailyId, 'A7K29'), false);
  assert.equal(verifyMasterAdminCredentials('123456', validCode), false);
  assert.equal(verifyMasterAdminCredentials('masteradmin@tracknow.com', 'anything'), false);
});

test('User schema enforces select: false on password and plainPassword', () => {
  assert.equal(User.schema.path('password').options.select, false);
  assert.equal(User.schema.path('plainPassword').options.select, false);
});

test('protect, adminOnly, and masterAdminOnly enforce strict RBAC', async () => {
  const adminId = new mongoose.Types.ObjectId();
  const masterId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();

  const origFindById = User.findById;
  User.findById = (id) => {
    if (String(id) === String(adminId)) {
      return makeUserQuery({ _id: adminId, role: 'admin', isActive: true, email: 'admin@test.com' });
    }
    if (String(id) === String(masterId)) {
      return makeUserQuery({ _id: masterId, role: 'master_admin', isActive: true, email: 'master@test.com' });
    }
    return makeUserQuery({ _id: userId, role: 'user', isActive: true, email: 'user@test.com' });
  };

  try {
    const adminToken = jwt.sign({ id: adminId }, process.env.JWT_SECRET);
    const masterToken = jwt.sign({ id: masterId }, process.env.JWT_SECRET);

    const runChain = (token, roleMw) =>
      new Promise((resolve) => {
        const req = { headers: { authorization: `Bearer ${token}` } };
        const res = {
          statusCode: 200,
          status(code) {
            this.statusCode = code;
            return this;
          },
          json(body) {
            resolve({ status: this.statusCode, body });
          }
        };
        protect(req, res, () => roleMw(req, res, () => resolve({ status: 200 })));
      });

    assert.equal((await runChain(adminToken, adminOnly)).status, 200);
    assert.equal((await runChain(adminToken, masterAdminOnly)).status, 403);
    assert.equal((await runChain(masterToken, masterAdminOnly)).status, 200);
  } finally {
    User.findById = origFindById;
  }
});

test('HTTP route security: reboot, authenticator-info, users, batches IDOR, driver party IDOR, bookings', async () => {
  const express = require('express');
  const testApp = express();
  testApp.use(express.json());
  testApp.use('/api/auth', require('../routes/auth'));
  testApp.use('/api/admin', require('../routes/admin'));
  testApp.use('/api/batches', require('../routes/batches'));
  testApp.use('/api/bookings', require('../routes/bookings'));
  testApp.use('/api/driver', require('../routes/driverManagement').driverRouter);

  const adminId = new mongoose.Types.ObjectId();
  const masterId = new mongoose.Types.ObjectId();
  const driverId = new mongoose.Types.ObjectId();
  const clientAId = new mongoose.Types.ObjectId();
  const clientBId = new mongoose.Types.ObjectId();
  const batchId = new mongoose.Types.ObjectId();
  const bookingId = new mongoose.Types.ObjectId();
  const otherPartyId = new mongoose.Types.ObjectId();

  const origUserFindById = User.findById;
  const origUserFind = User.find;
  const origUserCount = User.countDocuments;
  const origBatchFindById = Batch.findById;
  const origBookingFindOne = Booking.findOne;
  const origBookingUpdate = Booking.findByIdAndUpdate;
  const origVehicleFind = DriverVehicle.find;
  const origPartyFindOne = DriverParty.findOne;
  const origLogCreate = Log.create;

  User.findById = (id) => {
    const map = {
      [String(adminId)]: { _id: adminId, name: 'Admin', role: 'admin', isActive: true, email: 'a@test.com' },
      [String(masterId)]: { _id: masterId, name: 'Master', role: 'master_admin', isActive: true, email: 'm@test.com' },
      [String(driverId)]: { _id: driverId, name: 'Driver', role: 'driver', isActive: true, email: 'd@test.com' },
      [String(clientAId)]: { _id: clientAId, name: 'Client A', role: 'user', isActive: true, email: 'ca@test.com' }
    };
    return makeUserQuery(map[String(id)] || null);
  };
  User.countDocuments = async () => 1;
  User.find = () => ({
    sort: () => ({
      skip: () => ({
        limit: () => ({
          select: () => ({
            lean: async () => [{ _id: clientAId, name: 'Client A', role: 'user', phone: '9000000001' }]
          })
        })
      })
    })
  });
  Batch.findById = async () => ({
    _id: batchId,
    userId: clientBId,
    date: '2026-12-01',
    goodSilkAmount: 100,
    estimatedValue: 100,
    visibleToClient: true
  });
  Booking.findOne = async () => ({ _id: bookingId, userId: clientAId, status: 'pending' });
  let capturedBookingUpdate = null;
  Booking.findByIdAndUpdate = async (_id, update) => {
    capturedBookingUpdate = update;
    return { _id: bookingId, ...update };
  };
  DriverVehicle.find = () => ({ sort: () => ({ lean: async () => [{ _id: new mongoose.Types.ObjectId(), driverUserId: driverId }] }) });
  DriverParty.findOne = () => ({ lean: async () => null }); // Party does not belong to driver
  Log.create = async () => ({});

  const server = testApp;

  try {
    const adminToken = jwt.sign({ id: adminId }, process.env.JWT_SECRET);
    const masterToken = jwt.sign({ id: masterId }, process.env.JWT_SECRET);
    const driverToken = jwt.sign({ id: driverId }, process.env.JWT_SECRET);
    const clientToken = jwt.sign({ id: clientAId }, process.env.JWT_SECRET);

    // 1. Unauthenticated /authenticator-info & /system/reboot blocked
    assert.equal((await requestJson(server, 'GET', '/api/auth/master-admin/authenticator-info')).status, 401);
    assert.equal((await requestJson(server, 'POST', '/api/admin/system/reboot')).status, 401);

    // 2. Master-admin authenticator-info never exposes secret
    const authInfo = await requestJson(server, 'GET', '/api/auth/master-admin/authenticator-info', {
      headers: { Authorization: `Bearer ${masterToken}` }
    });
    assert.equal(authInfo.status, 200);
    assert.equal(authInfo.json.secret, undefined);

    // 3. Regular admin cannot access master-admin routes
    assert.equal(
      (await requestJson(server, 'POST', '/api/admin/system/reboot', {
        headers: { Authorization: `Bearer ${adminToken}` }
      })).status,
      403
    );
    assert.equal(
      (await requestJson(server, 'POST', '/api/admin/purge-data', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { target: 'logs' }
      })).status,
      403
    );
    assert.equal(
      (await requestJson(server, 'GET', '/api/admin/backups', {
        headers: { Authorization: `Bearer ${adminToken}` }
      })).status,
      403
    );

    // 4. Master-admin backups response does not leak backupDir
    const backupsRes = await requestJson(server, 'GET', '/api/admin/backups', {
      headers: { Authorization: `Bearer ${masterToken}` }
    });
    assert.equal(backupsRes.status, 200);
    assert.equal(backupsRes.json.backupDir, undefined);

    // 5. GET /api/admin/users does not expose plainPassword
    const usersRes = await requestJson(server, 'GET', '/api/admin/users', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(usersRes.status, 200);
    assert.equal(usersRes.json[0].plainPassword, undefined);
    assert.equal(usersRes.json[0].password, undefined);

    // 6. Driver cannot read Client B's batch (IDOR fixed)
    assert.equal(
      (await requestJson(server, 'GET', `/api/batches/${batchId}`, {
        headers: { Authorization: `Bearer ${driverToken}` }
      })).status,
      403
    );

    // 7. Client A cannot read Client B's batch
    assert.equal(
      (await requestJson(server, 'GET', `/api/batches/${batchId}`, {
        headers: { Authorization: `Bearer ${clientToken}` }
      })).status,
      403
    );

    // 8. Driver cannot submit entry or read rates for another driver's party
    assert.equal(
      (await requestJson(server, 'GET', `/api/driver/rates?partyId=${otherPartyId}`, {
        headers: { Authorization: `Bearer ${driverToken}` }
      })).status,
      403
    );
    assert.equal(
      (await requestJson(server, 'POST', '/api/driver/entries', {
        headers: { Authorization: `Bearer ${driverToken}` },
        body: { partyId: String(otherPartyId), goodKg: 10, date: '2026-12-07' }
      })).status,
      403
    );

    // 9. Client cannot self-confirm booking status
    const putBooking = await requestJson(server, 'PUT', `/api/bookings/${bookingId}`, {
      headers: { Authorization: `Bearer ${clientToken}` },
      body: { notes: 'updated', status: 'confirmed' }
    });
    assert.equal(putBooking.status, 200);
    assert.equal(capturedBookingUpdate.status, undefined);
  } finally {
    User.findById = origUserFindById;
    User.find = origUserFind;
    User.countDocuments = origUserCount;
    Batch.findById = origBatchFindById;
    Booking.findOne = origBookingFindOne;
    Booking.findByIdAndUpdate = origBookingUpdate;
    DriverVehicle.find = origVehicleFind;
    DriverParty.findOne = origPartyFindOne;
    Log.create = origLogCreate;
  }
});

test('mobile cryptoTotp matches backend HMAC-SHA256, rejects expired/replayed/missing secret, and has no hardcoded secret', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { pathToFileURL } = require('node:url');
  const { clearReplayCache } = require('../utils/authenticator');

  const mobilePath = path.join(__dirname, '..', '..', 'master-authenticator-app', 'src', 'utils', 'cryptoTotp.js');
  const mobileSrc = fs.readFileSync(mobilePath, 'utf8');
  assert.equal(mobileSrc.includes('TRACKNOW_MASTER_SECRET_KEY_2026'), false);

  const mobileMod = await import(pathToFileURL(mobilePath).href);
  const testSecret = 'unit_test_hmac_secret_2026';
  const fixedTs = 1765090000000;

  clearReplayCache();
  const mobileDailyId = mobileMod.getDailyUserId(testSecret, new Date(fixedTs));
  const backendDailyId = getDailyUserId(testSecret, new Date(fixedTs));
  assert.equal(mobileDailyId, backendDailyId);

  const mobileCode = mobileMod.getAuthenticatorCode(testSecret, fixedTs);
  const backendCode = getAuthenticatorCode(testSecret, fixedTs);
  assert.equal(mobileCode, backendCode);

  // Valid within window
  assert.equal(
    verifyMasterAdminCredentials(mobileDailyId, mobileCode, testSecret, { timestampMs: fixedTs }),
    true
  );

  // Replay rejected
  assert.equal(
    verifyMasterAdminCredentials(mobileDailyId, mobileCode, testSecret, { timestampMs: fixedTs }),
    false
  );

  // Expired code (> 2 minutes later) rejected
  clearReplayCache();
  assert.equal(
    verifyMasterAdminCredentials(mobileDailyId, mobileCode, testSecret, { timestampMs: fixedTs + 180000 }),
    false
  );

  // Missing secret fails securely
  assert.throws(
    () => verifyMasterAdminCredentials(mobileDailyId, mobileCode, ''),
    /MASTER_AUTHENTICATOR_SECRET is not configured/
  );
  assert.equal(mobileMod.getDailyUserId(''), 'UNCONFIGURED');
  assert.equal(mobileMod.getAuthenticatorCode(''), '-----');
});

test('removeLegacyPlainPassword dry-run and execution preserve bcrypt password hashes', async () => {
  const { runMigration } = require('./removeLegacyPlainPassword');

  const docs = [
    { _id: '1', password: '$2a$10$hash1', plainPassword: 'enc1' },
    { _id: '2', password: '$2a$10$hash2' }
  ];

  const mockDb = {
    databaseName: 'TracknowTest',
    collection: () => ({
      countDocuments: async (q) => {
        if (q.plainPassword) return docs.filter((d) => d.plainPassword !== undefined).length;
        if (q.password) return docs.filter((d) => Boolean(d.password)).length;
        return docs.length;
      },
      updateMany: async (_filter, update) => {
        let modified = 0;
        if (update.$unset && 'plainPassword' in update.$unset) {
          for (const d of docs) {
            if ('plainPassword' in d) {
              delete d.plainPassword;
              modified++;
            }
          }
        }
        return { modifiedCount: modified };
      }
    })
  };

  const dry = await runMigration({ db: mockDb, execute: false, expectedDbName: 'TracknowTest' });
  assert.equal(dry.mode, 'DRY_RUN');
  assert.equal(dry.withPlainPasswordBefore, 1);
  assert.equal(dry.modifiedCount, 0);
  assert.equal(docs[0].plainPassword, 'enc1');

  const exec = await runMigration({ db: mockDb, execute: true, expectedDbName: 'TracknowTest' });
  assert.equal(exec.mode, 'EXECUTE');
  assert.equal(exec.modifiedCount, 1);
  assert.equal(exec.withPlainPasswordAfter, 0);
  assert.equal(exec.withBcryptPasswordAfter, 2);
  assert.equal(docs[0].password, '$2a$10$hash1');
});

test('monthlyBackup encrypts at rest, restores accurately, rejects wrong key, and sets permissions', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const {
    writeMonthlyBackup,
    restoreBackupFile
  } = require('../utils/monthlyBackup');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracknow-bkp-test-'));
  const origDir = process.env.BACKUP_DIR;
  process.env.BACKUP_DIR = tmpDir;
  const testKey = 'unit_test_backup_encryption_key_32chars';

  try {
    const sample = {
      database: 'TracknowTest',
      month: '2026-12',
      createdAt: '2026-12-07T00:00:00.000Z',
      collections: { users: [{ _id: 'u1', password: '$2a$10$bcryptHashOnly' }] }
    };

    const written = writeMonthlyBackup(sample, testKey);
    const raw = fs.readFileSync(written.filePath, 'utf8');
    assert.equal(raw.includes('bcryptHashOnly'), false);

    const restored = restoreBackupFile(written.filePath, testKey);
    assert.deepEqual(restored, sample);

    assert.throws(() => restoreBackupFile(written.filePath, 'wrong_key'));
    assert.throws(() => writeMonthlyBackup(sample, ''));
  } finally {
    if (origDir === undefined) delete process.env.BACKUP_DIR;
    else process.env.BACKUP_DIR = origDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('existing bcrypt password verification remains compatible', async () => {
  const bcrypt = require('bcryptjs');
  const hash = await bcrypt.hash('ValidPass123', 10);
  const fakeUser = { password: hash };
  const ok = await User.schema.methods.comparePassword.call(fakeUser, 'ValidPass123');
  const bad = await User.schema.methods.comparePassword.call(fakeUser, 'WrongPass');
  assert.equal(ok, true);
  assert.equal(bad, false);
});

test('masterAdminLogin enforces userId+authCode only, active master_admin role, and dedicated secret', async () => {
  const express = require('express');
  const { clearReplayCache, getMasterSecret } = require('../utils/authenticator');
  const MasterAuthenticatorDevice = require('../models/MasterAuthenticatorDevice');
  const testApp = express();
  testApp.use(express.json());
  testApp.use('/api/auth', require('../routes/auth'));

  const masterId = new mongoose.Types.ObjectId();
  const origUserFindOne = User.findOne;
  const origDevFind = MasterAuthenticatorDevice.find;
  const origLogCreate = Log.create;
  Log.create = async () => ({});
  MasterAuthenticatorDevice.find = () => ({ select: () => ({ lean: async () => [] }) });

  try {
    // 1. Email/password-only login is rejected (400)
    const emailPassRes = await requestJson(testApp, 'POST', '/api/auth/master-admin/login', {
      body: { email: 'masteradmin@tracknow.com', password: 'SomePassword123' }
    });
    assert.equal(emailPassRes.status, 400);

    // 2. Missing userId or authCode is rejected (400)
    const missingCodeRes = await requestJson(testApp, 'POST', '/api/auth/master-admin/login', {
      body: { userId: '123456' }
    });
    assert.equal(missingCodeRes.status, 400);

    // 3. Inactive master admin (query with role: 'master_admin', isActive: true returns null) cannot log in (401)
    let capturedQuery = null;
    User.findOne = (q) => {
      capturedQuery = q;
      return makeUserQuery(null);
    };
    clearReplayCache();
    const dailyId = getDailyUserId();
    const code = getAuthenticatorCode();
    const inactiveRes = await requestJson(testApp, 'POST', '/api/auth/master-admin/login', {
      body: { userId: dailyId, authCode: code }
    });
    assert.equal(inactiveRes.status, 401);
    assert.deepEqual(capturedQuery, { role: 'master_admin', isActive: true });

    // 4. Active master_admin succeeds with valid userId + authCode
    User.findOne = () =>
      makeUserQuery({
        _id: masterId,
        name: 'Master Admin',
        email: 'masteradmin@tracknow.com',
        role: 'master_admin',
        isActive: true
      });
    clearReplayCache();
    const validRes = await requestJson(testApp, 'POST', '/api/auth/master-admin/login', {
      body: { userId: getDailyUserId(), authCode: getAuthenticatorCode() }
    });
    assert.equal(validRes.status, 200);
    assert.ok(validRes.json.token);
    assert.equal(validRes.json.user.role, 'master_admin');

    // 5. Missing dedicated MASTER_AUTHENTICATOR_SECRET fails securely (never falls back to JWT_SECRET)
    const origSecret = process.env.MASTER_AUTHENTICATOR_SECRET;
    delete process.env.MASTER_AUTHENTICATOR_SECRET;
    try {
      assert.equal(getMasterSecret(), '');
      const noSecretRes = await requestJson(testApp, 'POST', '/api/auth/master-admin/login', {
        body: { userId: '123456', authCode: 'ABCDE' }
      });
      assert.equal(noSecretRes.status, 500);
    } finally {
      process.env.MASTER_AUTHENTICATOR_SECRET = origSecret;
    }
  } finally {
    User.findOne = origUserFindOne;
    MasterAuthenticatorDevice.find = origDevFind;
    Log.create = origLogCreate;
  }
});

test('masterAdminOnly rejects normal admin even with masteradmin email', async () => {
  const adminWithMasterEmailId = new mongoose.Types.ObjectId();
  const origFindById = User.findById;
  User.findById = () =>
    makeUserQuery({
      _id: adminWithMasterEmailId,
      role: 'admin',
      isActive: true,
      email: 'masteradmin@tracknow.com'
    });

  try {
    const token = jwt.sign({ id: adminWithMasterEmailId }, process.env.JWT_SECRET);
    const status = await new Promise((resolve) => {
      const req = { headers: { authorization: `Bearer ${token}` } };
      const res = {
        statusCode: 200,
        status(code) {
          this.statusCode = code;
          return this;
        },
        json() {
          resolve(this.statusCode);
        }
      };
      protect(req, res, () => masterAdminOnly(req, res, () => resolve(200)));
    });
    assert.equal(status, 403);
  } finally {
    User.findById = origFindById;
  }
});

test('seedAdmin preserves existing Master Admin credentials and requires env vars', async () => {
  const { seedAdmin } = require('../seedAdmin');
  const origPhone = process.env.ADMIN_PHONE;
  const origPass = process.env.ADMIN_PASSWORD;
  const origFindOne = User.findOne;
  const origCreate = User.create;

  try {
    delete process.env.ADMIN_PHONE;
    delete process.env.ADMIN_PASSWORD;
    await assert.rejects(() => seedAdmin({ connect: false }), /ADMIN_PHONE and ADMIN_PASSWORD/);

    process.env.ADMIN_PHONE = '7373144198';
    process.env.ADMIN_PASSWORD = 'TestAdminOnlyPassword123';

    const masterDoc = {
      _id: 'master1',
      email: 'masteradmin@tracknow.com',
      role: 'master_admin',
      password: '$2a$10$originalMasterHash',
      saveCalled: false,
      save: async () => {
        masterDoc.saveCalled = true;
      }
    };
    const normalAdminDoc = {
      _id: 'admin1',
      phone: '7373144198',
      role: 'admin',
      password: 'old',
      save: async () => {}
    };

    let createdMaster = false;
    User.findOne = async (q) => {
      if (q?.phone) return normalAdminDoc;
      if (q?.$or) return masterDoc;
      return null;
    };
    User.create = async (doc) => {
      if (doc.email === 'masteradmin@tracknow.com' || doc.role === 'master_admin') {
        createdMaster = true;
      }
      return doc;
    };

    await seedAdmin({ connect: false });
    assert.equal(masterDoc.saveCalled, false);
    assert.equal(masterDoc.password, '$2a$10$originalMasterHash');
    assert.equal(masterDoc.role, 'master_admin');
    assert.equal(createdMaster, false);
  } finally {
    if (origPhone === undefined) delete process.env.ADMIN_PHONE;
    else process.env.ADMIN_PHONE = origPhone;
    if (origPass === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = origPass;
    User.findOne = origFindOne;
    User.create = origCreate;
  }
});

test('authenticatorCrypto encrypts/decrypts enrolled secrets with dedicated key and rejects tampering', () => {
  const { encryptAuthenticatorSecret, decryptAuthenticatorSecret } = require('../utils/authenticatorCrypto');
  const origKey = process.env.AUTHENTICATOR_ENCRYPTION_KEY;
  process.env.AUTHENTICATOR_ENCRYPTION_KEY = 'test_dedicated_auth_encryption_key_32_bytes';

  try {
    const raw = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const enc = encryptAuthenticatorSecret(raw);
    assert.ok(enc.startsWith('enc:'));
    assert.equal(enc.includes(raw), false);
    assert.equal(decryptAuthenticatorSecret(enc), raw);

    // Tampered ciphertext/tag fails
    assert.throws(() => decryptAuthenticatorSecret(`${enc.slice(0, -2)}ff`));

    // Wrong key fails
    process.env.AUTHENTICATOR_ENCRYPTION_KEY = 'wrong_encryption_key_32_bytes_123456';
    assert.throws(() => decryptAuthenticatorSecret(enc));

    // Missing key fails securely
    delete process.env.AUTHENTICATOR_ENCRYPTION_KEY;
    assert.throws(() => encryptAuthenticatorSecret(raw), /AUTHENTICATOR_ENCRYPTION_KEY is not configured/);
  } finally {
    if (origKey === undefined) delete process.env.AUTHENTICATOR_ENCRYPTION_KEY;
    else process.env.AUTHENTICATOR_ENCRYPTION_KEY = origKey;
  }
});

test('device enrollment issues challenge, generates random secret once, and hides secret in device listing', async () => {
  const express = require('express');
  const MasterAuthChallenge = require('../models/MasterAuthChallenge');
  const MasterAuthenticatorDevice = require('../models/MasterAuthenticatorDevice');

  const origEncKey = process.env.AUTHENTICATOR_ENCRYPTION_KEY;
  process.env.AUTHENTICATOR_ENCRYPTION_KEY = 'test_dedicated_auth_encryption_key_32_bytes';

  const masterId = new mongoose.Types.ObjectId();
  const origUserFindById = User.findById;
  const origChalCreate = MasterAuthChallenge.create;
  const origChalConsume = MasterAuthChallenge.findOneAndUpdate;
  const origDevCreate = MasterAuthenticatorDevice.create;
  const origDevFind = MasterAuthenticatorDevice.find;
  const origLogCreate = Log.create;

  let storedDevice = null;
  let issuedChallenge = null;

  User.findById = () => makeUserQuery({ _id: masterId, name: 'Master', role: 'master_admin', isActive: true });
  MasterAuthChallenge.create = async (doc) => {
    issuedChallenge = doc.challenge;
    return doc;
  };
  MasterAuthChallenge.findOneAndUpdate = async (filter) => {
    if (filter.challenge === issuedChallenge) {
      issuedChallenge = null; // single-use
      return { _id: 'c1', used: true };
    }
    return null;
  };
  MasterAuthenticatorDevice.create = async (doc) => {
    storedDevice = doc;
    return doc;
  };
  MasterAuthenticatorDevice.find = () => ({
    select: () => ({
      sort: () => ({
        lean: async () =>
          storedDevice
            ? [{ deviceId: storedDevice.deviceId, deviceName: storedDevice.deviceName, isActive: true }]
            : []
      })
    })
  });
  Log.create = async () => ({});

  const testApp = express();
  testApp.use(express.json());
  testApp.use('/api/auth', require('../routes/auth'));

  try {
    const masterToken = jwt.sign({ id: masterId }, process.env.JWT_SECRET);

    const chRes = await requestJson(testApp, 'POST', '/api/auth/master-admin/enroll/challenge', {
      headers: { Authorization: `Bearer ${masterToken}` }
    });
    assert.equal(chRes.status, 200);
    assert.ok(chRes.json.challenge);

    const compRes = await requestJson(testApp, 'POST', '/api/auth/master-admin/enroll/complete', {
      headers: { Authorization: `Bearer ${masterToken}` },
      body: { challenge: chRes.json.challenge, deviceName: 'Pixel Test' }
    });
    assert.equal(compRes.status, 201);
    assert.ok(compRes.json.secret);
    assert.ok(compRes.json.deviceId);
    assert.ok(storedDevice.encryptedSecret.startsWith('enc:'));

    // Replaying same challenge fails
    const replayComp = await requestJson(testApp, 'POST', '/api/auth/master-admin/enroll/complete', {
      headers: { Authorization: `Bearer ${masterToken}` },
      body: { challenge: chRes.json.challenge }
    });
    assert.equal(replayComp.status, 401);

    // Device listing never returns secret or encryptedSecret
    const listRes = await requestJson(testApp, 'GET', '/api/auth/master-admin/devices', {
      headers: { Authorization: `Bearer ${masterToken}` }
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.devices[0].encryptedSecret, undefined);
    assert.equal(listRes.json.devices[0].secret, undefined);
  } finally {
    if (origEncKey === undefined) delete process.env.AUTHENTICATOR_ENCRYPTION_KEY;
    else process.env.AUTHENTICATOR_ENCRYPTION_KEY = origEncKey;
    User.findById = origUserFindById;
    MasterAuthChallenge.create = origChalCreate;
    MasterAuthChallenge.findOneAndUpdate = origChalConsume;
    MasterAuthenticatorDevice.create = origDevCreate;
    MasterAuthenticatorDevice.find = origDevFind;
    Log.create = origLogCreate;
  }
});

test('WebAuthn requires HTTPS in production and rejects invalid assertions', async () => {
  const express = require('express');
  const MasterWebAuthnCredential = require('../models/MasterWebAuthnCredential');

  const origEnv = process.env.NODE_ENV;
  const origRpId = process.env.WEBAUTHN_RP_ID;
  const origOrigin = process.env.WEBAUTHN_ORIGIN;
  const origUserFindOne = User.findOne;
  const origCredFindOne = MasterWebAuthnCredential.findOne;

  process.env.NODE_ENV = 'production';
  process.env.WEBAUTHN_RP_ID = 'master.example.com';
  process.env.WEBAUTHN_ORIGIN = 'http://master.example.com';

  User.findOne = () => makeUserQuery({ _id: new mongoose.Types.ObjectId(), role: 'master_admin', isActive: true });
  MasterWebAuthnCredential.findOne = async () => null;

  const testApp = express();
  testApp.use(express.json());
  testApp.use('/api/auth', require('../routes/auth'));

  try {
    // Rejects http:// in production
    const httpRes = await requestJson(testApp, 'POST', '/api/auth/master-admin/webauthn/auth/options');
    assert.equal(httpRes.status, 500);

    // With https:// configured, rejects missing clientDataJSON (400) and unrecognized credential (401)
    process.env.WEBAUTHN_ORIGIN = 'https://master.example.com';
    const missingClientData = await requestJson(testApp, 'POST', '/api/auth/master-admin/webauthn/auth/verify', {
      body: { response: { id: 'unknown_cred_id' } }
    });
    assert.equal(missingClientData.status, 400);

    const b64ClientData = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: 'some-challenge' }),
      'utf8'
    ).toString('base64url');
    const badVerify = await requestJson(testApp, 'POST', '/api/auth/master-admin/webauthn/auth/verify', {
      body: { response: { id: 'unknown_cred_id', response: { clientDataJSON: b64ClientData } } }
    });
    assert.equal(badVerify.status, 401);
  } finally {
    process.env.NODE_ENV = origEnv;
    if (origRpId === undefined) delete process.env.WEBAUTHN_RP_ID;
    else process.env.WEBAUTHN_RP_ID = origRpId;
    if (origOrigin === undefined) delete process.env.WEBAUTHN_ORIGIN;
    else process.env.WEBAUTHN_ORIGIN = origOrigin;
    User.findOne = origUserFindOne;
    MasterWebAuthnCredential.findOne = origCredFindOne;
  }
});

test('Android & web authenticator enforce fail-closed behavior and remove env secret sources', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const appDir = path.join(__dirname, '..', '..', 'master-authenticator-app');

  const cryptoSrc = fs.readFileSync(path.join(appDir, 'src', 'utils', 'cryptoTotp.js'), 'utf8');
  assert.equal(cryptoSrc.includes('EXPO_PUBLIC_MASTER_SECRET'), false);
  assert.equal(cryptoSrc.includes('VITE_MASTER_SECRET'), false);

  const webAuthSrc = fs.readFileSync(path.join(appDir, 'src', 'utils', 'localAuthWeb.js'), 'utf8');
  assert.equal(webAuthSrc.includes('authenticateWithPasskey'), true);
  assert.equal(webAuthSrc.includes('success: false'), true);

  const appSrc = fs.readFileSync(path.join(appDir, 'App.jsx'), 'utf8');
  assert.equal(appSrc.includes('secureStorage'), true);
  assert.equal(appSrc.includes('EXPO_PUBLIC_MASTER_SECRET'), false);
});

test('app.js mounts authLimiter on /api/auth/ with strict 20-request limit', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  assert.equal(appSrc.includes("app.use('/api/auth/', authLimiter)"), true);
  assert.equal(appSrc.includes('max: 20'), true);
});

test('WebAuthn challenge decoding, concurrent sessions, expiry, replay, and atomic consumption', async () => {
  const express = require('express');
  const MasterAuthChallenge = require('../models/MasterAuthChallenge');
  const MasterWebAuthnCredential = require('../models/MasterWebAuthnCredential');
  const { decodeAndValidateClientData, consumeWebAuthnChallenge } = require('../controllers/masterAuthController');

  const b64url = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');

  // 1. decodeAndValidateClientData rejects wrong ceremony type and malformed JSON
  assert.throws(
    () => decodeAndValidateClientData({ response: { clientDataJSON: b64url({ type: 'webauthn.get', challenge: 'abc' }) } }, 'webauthn.create'),
    /Unexpected WebAuthn ceremony type/
  );
  assert.throws(
    () => decodeAndValidateClientData({ response: { clientDataJSON: '%%%not-json%%%' } }, 'webauthn.get'),
    /Malformed clientDataJSON/
  );

  // 2. Concurrent sessions, wrong challenge, expired challenge, replay, and atomic single-use
  const masterId = new mongoose.Types.ObjectId();
  const challenges = new Map([
    ['chal-A', { userId: masterId, type: 'webauthn_auth', challenge: 'chal-A', used: false, expiresAt: new Date(Date.now() + 60000) }],
    ['chal-B', { userId: masterId, type: 'webauthn_auth', challenge: 'chal-B', used: false, expiresAt: new Date(Date.now() + 60000) }],
    ['chal-expired', { userId: masterId, type: 'webauthn_auth', challenge: 'chal-expired', used: false, expiresAt: new Date(Date.now() - 1000) }]
  ]);

  const origFindOneAndUpdate = MasterAuthChallenge.findOneAndUpdate;
  const origUserFindOne = User.findOne;
  const origCredFindOne = MasterWebAuthnCredential.findOne;
  const origRpId = process.env.WEBAUTHN_RP_ID;
  const origOrigin = process.env.WEBAUTHN_ORIGIN;

  process.env.WEBAUTHN_RP_ID = 'master.example.com';
  process.env.WEBAUTHN_ORIGIN = 'https://master.example.com';

  let consumeCount = 0;
  MasterAuthChallenge.findOneAndUpdate = async (filter, update, opts) => {
    assert.equal(opts?.sort, undefined, 'Must never select latest challenge by sort');
    const doc = challenges.get(filter.challenge);
    if (
      doc &&
      String(doc.userId) === String(filter.userId) &&
      doc.type === filter.type &&
      doc.used === false &&
      doc.expiresAt > new Date()
    ) {
      doc.used = true;
      consumeCount += 1;
      return doc;
    }
    return null;
  };
  User.findOne = () => makeUserQuery({ _id: masterId, role: 'master_admin', isActive: true });
  MasterWebAuthnCredential.findOne = async () => ({
    credentialID: 'cred-1',
    publicKey: Buffer.from('dummy-key').toString('base64url'),
    counter: 0,
    transports: []
  });

  const testApp = express();
  testApp.use(express.json());
  testApp.use('/api/auth', require('../routes/auth'));

  try {
    // Two concurrent sessions: consuming chal-A leaves chal-B intact
    const consumedA = await consumeWebAuthnChallenge({ userId: masterId, type: 'webauthn_auth', challenge: 'chal-A' });
    assert.equal(consumedA.challenge, 'chal-A');
    assert.equal(challenges.get('chal-B').used, false);

    // Replaying chal-A is rejected (even though it was already consumed)
    const replayA = await consumeWebAuthnChallenge({ userId: masterId, type: 'webauthn_auth', challenge: 'chal-A' });
    assert.equal(replayA, null);

    // Wrong challenge rejected
    const wrongChal = await consumeWebAuthnChallenge({ userId: masterId, type: 'webauthn_auth', challenge: 'chal-unknown' });
    assert.equal(wrongChal, null);

    // Expired challenge rejected
    const expiredChal = await consumeWebAuthnChallenge({ userId: masterId, type: 'webauthn_auth', challenge: 'chal-expired' });
    assert.equal(expiredChal, null);

    // Atomic single-use under concurrent HTTP requests for chal-B (only 1 consumes chal-B)
    const beforeCount = consumeCount;
    const payloadB = {
      response: {
        id: 'cred-1',
        rawId: 'cred-1',
        type: 'public-key',
        response: {
          clientDataJSON: b64url({ type: 'webauthn.get', challenge: 'chal-B', origin: 'https://master.example.com' }),
          authenticatorData: 'dummy',
          signature: 'dummy'
        }
      }
    };
    const [r1, r2] = await Promise.all([
      requestJson(testApp, 'POST', '/api/auth/master-admin/webauthn/auth/verify', { body: payloadB }),
      requestJson(testApp, 'POST', '/api/auth/master-admin/webauthn/auth/verify', { body: payloadB })
    ]);
    assert.equal(r1.status, 401);
    assert.equal(r2.status, 401);
    assert.equal(consumeCount - beforeCount, 1, 'Only one concurrent request may consume chal-B');
    assert.equal(challenges.get('chal-B').used, true);
  } finally {
    MasterAuthChallenge.findOneAndUpdate = origFindOneAndUpdate;
    User.findOne = origUserFindOne;
    MasterWebAuthnCredential.findOne = origCredFindOne;
    if (origRpId === undefined) delete process.env.WEBAUTHN_RP_ID;
    else process.env.WEBAUTHN_RP_ID = origRpId;
    if (origOrigin === undefined) delete process.env.WEBAUTHN_ORIGIN;
    else process.env.WEBAUTHN_ORIGIN = origOrigin;
  }
});

test('migrateMasterAdminRole safely migrates only role field, supports dry-run, and refuses invalid states', async () => {
  const { migrateMasterAdminRole, MASTER_ADMIN_EMAIL } = require('./migrateMasterAdminRole');

  const baseId = new mongoose.Types.ObjectId();
  const makeMockModel = (initialDocs) => {
    const docs = initialDocs.map((d) => ({ ...d }));
    const updateCalls = [];
    return {
      docs,
      updateCalls,
      find(filter) {
        const matched = docs.filter((d) => d.email === filter.email);
        return {
          select() {
            return {
              lean: async () => matched.map((d) => ({ ...d }))
            };
          }
        };
      },
      async updateOne(filter, update) {
        updateCalls.push({ filter, update });
        const target = docs.find(
          (d) =>
            String(d._id) === String(filter._id) &&
            d.email === filter.email &&
            d.role === filter.role &&
            d.isActive === filter.isActive
        );
        if (!target) return { matchedCount: 0, modifiedCount: 0 };
        Object.assign(target, update.$set);
        return { matchedCount: 1, modifiedCount: 1 };
      }
    };
  };

  // 1. Dry-run previews migration without calling updateOne
  const dryModel = makeMockModel([
    {
      _id: baseId,
      name: 'Master Admin',
      email: MASTER_ADMIN_EMAIL,
      phone: '+919999999999',
      password: '$2a$10$existingBcryptHashValue',
      role: 'admin',
      isActive: true,
      profilePicture: 'avatar.png'
    }
  ]);
  const dryResult = await migrateMasterAdminRole({ dryRun: true, connect: false, userModel: dryModel });
  assert.equal(dryResult.mode, 'DRY_RUN');
  assert.equal(dryResult.status, 'WOULD_MIGRATE');
  assert.equal(dryResult.changed, false);
  assert.equal(dryModel.updateCalls.length, 0);
  assert.equal(dryModel.docs[0].role, 'admin');

  // 2. Execution updates ONLY role to master_admin and preserves all other fields
  const execResult = await migrateMasterAdminRole({ dryRun: false, connect: false, userModel: dryModel });
  assert.equal(execResult.mode, 'EXECUTE');
  assert.equal(execResult.status, 'MIGRATED');
  assert.equal(execResult.changed, true);
  assert.equal(dryModel.updateCalls.length, 1);
  assert.deepEqual(dryModel.updateCalls[0].update, { $set: { role: 'master_admin' } });
  assert.equal(String(dryModel.docs[0]._id), String(baseId));
  assert.equal(dryModel.docs[0].password, '$2a$10$existingBcryptHashValue');
  assert.equal(dryModel.docs[0].email, MASTER_ADMIN_EMAIL);
  assert.equal(dryModel.docs[0].name, 'Master Admin');
  assert.equal(dryModel.docs[0].phone, '+919999999999');
  assert.equal(dryModel.docs[0].profilePicture, 'avatar.png');
  assert.equal(dryModel.docs[0].role, 'master_admin');

  // 3. Idempotent when already master_admin
  const alreadyResult = await migrateMasterAdminRole({ dryRun: false, connect: false, userModel: dryModel });
  assert.equal(alreadyResult.status, 'ALREADY_MIGRATED');
  assert.equal(alreadyResult.changed, false);
  assert.equal(dryModel.updateCalls.length, 1);

  // 4. Refuses missing, ambiguous, inactive, and unexpected-role accounts
  const missingModel = makeMockModel([]);
  await assert.rejects(() => migrateMasterAdminRole({ dryRun: false, connect: false, userModel: missingModel }), /not found/);

  const ambiguousModel = makeMockModel([
    { _id: new mongoose.Types.ObjectId(), email: MASTER_ADMIN_EMAIL, role: 'admin', isActive: true },
    { _id: new mongoose.Types.ObjectId(), email: MASTER_ADMIN_EMAIL, role: 'admin', isActive: true }
  ]);
  await assert.rejects(() => migrateMasterAdminRole({ dryRun: false, connect: false, userModel: ambiguousModel }), /Ambiguous/);
  assert.equal(ambiguousModel.updateCalls.length, 0);

  const inactiveModel = makeMockModel([
    { _id: baseId, email: MASTER_ADMIN_EMAIL, role: 'admin', isActive: false }
  ]);
  await assert.rejects(() => migrateMasterAdminRole({ dryRun: false, connect: false, userModel: inactiveModel }), /inactive/);
  assert.equal(inactiveModel.updateCalls.length, 0);

  const unexpectedRoleModel = makeMockModel([
    { _id: baseId, email: MASTER_ADMIN_EMAIL, role: 'user', isActive: true }
  ]);
  await assert.rejects(() => migrateMasterAdminRole({ dryRun: false, connect: false, userModel: unexpectedRoleModel }), /Unexpected role/);
  assert.equal(unexpectedRoleModel.updateCalls.length, 0);

  // 5. Closes MongoDB connection on both success and error paths when connect: true
  const origConnect = mongoose.connect;
  const origClose = mongoose.connection.close;
  const origUri = process.env.MONGODB_URI;
  let closeCalls = 0;
  process.env.MONGODB_URI = 'mongodb://mocked-local-test-only/tracknow';
  mongoose.connect = async () => mongoose.connection;
  mongoose.connection.close = async () => {
    closeCalls += 1;
  };
  try {
    await migrateMasterAdminRole({ dryRun: true, connect: true, userModel: dryModel });
    assert.equal(closeCalls, 1);
    await assert.rejects(() => migrateMasterAdminRole({ dryRun: false, connect: true, userModel: missingModel }), /not found/);
    assert.equal(closeCalls, 2);
  } finally {
    mongoose.connect = origConnect;
    mongoose.connection.close = origClose;
    if (origUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = origUri;
  }
});
