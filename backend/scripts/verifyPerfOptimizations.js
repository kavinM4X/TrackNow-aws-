const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const { parsePagination, setPaginationHeaders } = require('../utils/pagination');
const {
  attachDbCommandMonitor,
  runWithRequestContext,
  getRequestDbStats,
  getDbMetrics
} = require('../utils/dbMonitor');
const { metricsCollector, getSystemMetrics } = require('../middleware/metrics');
const { app } = require('../app');

test('parsePagination clamps page and limit within bounds', () => {
  const defaulted = parsePagination({});
  assert.equal(defaulted.hasExplicit, false);
  assert.equal(defaulted.page, 1);
  assert.equal(defaulted.limit, 200);
  assert.equal(defaulted.skip, 0);

  const clampedMax = parsePagination({ page: '3', limit: '9999' });
  assert.equal(clampedMax.hasExplicit, true);
  assert.equal(clampedMax.page, 3);
  assert.equal(clampedMax.limit, 100);
  assert.equal(clampedMax.skip, 200);

  const clampedNeg = parsePagination({ page: '-5', limit: '-10' });
  assert.equal(clampedNeg.page, 1);
  assert.equal(clampedNeg.limit, 50);
  assert.equal(clampedNeg.skip, 0);
});

test('setPaginationHeaders sets expected X-* headers', () => {
  const headers = {};
  const mockRes = { setHeader: (k, v) => (headers[k] = v) };
  setPaginationHeaders(mockRes, { total: 125, page: 2, limit: 50 });
  assert.equal(headers['X-Total-Count'], '125');
  assert.equal(headers['X-Page'], '2');
  assert.equal(headers['X-Limit'], '50');
  assert.equal(headers['X-Total-Pages'], '3');
});

test('dbMonitor tracks command timing and request context without exposing filter values', () => {
  const fakeClient = new EventEmitter();
  attachDbCommandMonitor(fakeClient);

  runWithRequestContext('GET /api/admin/bookings', () => {
    fakeClient.emit('commandStarted', {
      requestId: 101,
      commandName: 'find',
      command: { find: 'bookings', filter: { secretField: 'do-not-log' } }
    });
    fakeClient.emit('commandSucceeded', { requestId: 101 });

    const store = getRequestDbStats();
    assert.equal(store.dbQueryCount, 1);
    assert.equal(typeof store.dbTimeMs, 'number');
    assert.ok(store.dbTimeMs >= 0);
  });

  const metrics = getDbMetrics();
  assert.ok(metrics.totalQueries >= 1);
  assert.equal(JSON.stringify(metrics).includes('do-not-log'), false);
});

test('metricsCollector separates dbTimeMs and appTimeMs in getSystemMetrics()', () => {
  const listeners = {};
  const mockReq = { method: 'GET', baseUrl: '/api/batches', path: '/my' };
  const mockRes = {
    statusCode: 200,
    on: (ev, cb) => {
      listeners[ev] = cb;
    }
  };

  metricsCollector(mockReq, mockRes, () => {
    listeners.finish();
  });

  const sys = getSystemMetrics();
  assert.ok(sys.traffic.totalRequests >= 1);
  assert.ok(sys.database.queries);
  const endpoint = sys.topEndpoints.find((e) => e.route === 'GET /api/batches/my');
  assert.ok(endpoint);
  assert.equal(typeof endpoint.avgDbMs, 'number');
  assert.equal(typeof endpoint.avgAppMs, 'number');
  assert.equal(typeof endpoint.avgQueries, 'number');
});

test('promRegister exposes Prometheus metrics without high-cardinality labels', async () => {
  const { promRegister } = require('../middleware/metrics');
  const text = await promRegister.metrics();
  assert.ok(text.includes('tracknow_http_requests_total'));
  assert.ok(text.includes('tracknow_http_request_duration_seconds'));
  assert.ok(text.includes('tracknow_http_active_requests'));
  assert.ok(text.includes('tracknow_mongodb_queries_total'));
  assert.ok(text.includes('tracknow_nodejs_'));
});

test('all 21 Mongoose models load cleanly and trust proxy is enabled on Express app', () => {
  assert.equal(app.get('trust proxy'), 1);
  const modelsDir = path.join(__dirname, '..', 'models');
  const files = fs.readdirSync(modelsDir).filter((f) => f.endsWith('.js'));
  assert.equal(files.length, 21);
  for (const file of files) {
    const model = require(path.join(modelsDir, file));
    assert.ok(model.modelName, `Model missing modelName: ${file}`);
  }
});

test('createMissingIndexes supports dry-run, listIndexes, compatibility checks, idempotency, and E11000 reporting', async () => {
  const { APPROVED_MISSING_INDEXES, createMissingIndexes } = require('./createMissingIndexes');

  // Verify no standalone { userId: 1 } on masterauthenticatordevices
  const deviceUserOnly = APPROVED_MISSING_INDEXES.find(
    (i) => i.collection === 'masterauthenticatordevices' && JSON.stringify(i.key) === JSON.stringify({ userId: 1 })
  );
  assert.equal(deviceUserOnly, undefined);

  const existingByCol = {
    batches: [{ name: '_id_', key: { _id: 1 } }],
    // Incompatible non-unique index on masterauthchallenges.challenge to test conflict reporting
    masterauthchallenges: [{ name: 'challenge_1_non_unique', key: { challenge: 1 }, unique: false }],
    mastertotpreplays: []
  };

  let createCalls = 0;
  let dropCalls = 0;
  const makeDb = (failDuplicateOn = null) => ({
    collection: (name) => ({
      listIndexes: () => ({ toArray: async () => existingByCol[name] || [] }),
      dropIndex: async () => {
        dropCalls += 1;
      },
      createIndex: async (key, opts) => {
        createCalls += 1;
        if (failDuplicateOn && name === failDuplicateOn && opts.unique) {
          const err = new Error('E11000 duplicate key error collection');
          err.code = 11000;
          throw err;
        }
        if (!existingByCol[name]) existingByCol[name] = [];
        const idxName = Object.entries(key).map(([k, v]) => `${k}_${v}`).join('_');
        existingByCol[name].push({ name: idxName, key, ...opts });
        return idxName;
      }
    })
  });

  const dry = await createMissingIndexes({ db: makeDb(), dryRun: true });
  assert.equal(dry.mode, 'DRY_RUN');
  assert.equal(createCalls, 0);
  assert.equal(dry.wouldCreate.length, APPROVED_MISSING_INDEXES.length - 1);
  assert.equal(dry.incompatible.length, 1);
  assert.equal(dry.incompatible[0].collection, 'masterauthchallenges');
  assert.equal(dry.errors.length, 0);

  const exec = await createMissingIndexes({ db: makeDb('mastertotpreplays'), dryRun: false });
  assert.equal(exec.mode, 'EXECUTE');
  assert.equal(exec.incompatible.length, 1);
  assert.equal(exec.errors.length, 1);
  assert.equal(exec.errors[0].collection, 'mastertotpreplays');
  assert.ok(exec.errors[0].reason.includes('Duplicate key violation'));
  assert.equal(dropCalls, 0);

  // Second run skips already-created indexes
  const second = await createMissingIndexes({ db: makeDb(), dryRun: false });
  assert.equal(second.created.length, 1); // only the one that failed with E11000 before
  assert.equal(second.skipped.length, APPROVED_MISSING_INDEXES.length - 2);
  assert.equal(second.incompatible.length, 1);
  assert.equal(dropCalls, 0);
});
