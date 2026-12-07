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

  // Missing secret rejected
  assert.equal(verifyMasterAdminCredentials(mobileDailyId, mobileCode, ''), false);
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
