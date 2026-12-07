/**
 * TrackNow Safe Staged Read-Only Load Test Runner (Zero External Dependencies)
 *
 * Gradually ramps virtual users (1 -> 5 -> 10 -> 25 -> 50) against read-only endpoints,
 * captures client-side p50/p95/p99/RPS/errors, polls /api/metrics for DB & event-loop stats,
 * and aborts automatically if error rate exceeds MAX_ERROR_RATE.
 *
 * Usage:
 *   node load-tests/run-load-test.js
 * Env vars:
 *   BASE_URL=http://127.0.0.1:5000
 *   STAGES=1,5,10,25,50
 *   STAGE_DURATION_SEC=15
 *   COOLDOWN_SEC=2
 *   MAX_ERROR_RATE=0.10
 *   BENCHMARK_KEY=...
 *   METRICS_SECRET=...
 *   AUTH_TOKEN=... (optional; if omitted, uses ADMIN_PHONE/ADMIN_PASSWORD login once)
 */

const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const { performance } = require('node:perf_hooks');

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:5000').replace(/\/$/, '');
const STAGES = (process.env.STAGES || '1,5,10,25,50')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n > 0);
const STAGE_DURATION_SEC = Number(process.env.STAGE_DURATION_SEC) || 15;
const COOLDOWN_SEC = Number(process.env.COOLDOWN_SEC) || 2;
const MAX_ERROR_RATE = Number(process.env.MAX_ERROR_RATE) || 0.15;
const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS) || 10000;
const THINK_TIME_MS = Number(process.env.THINK_TIME_MS) || 50;

const BENCHMARK_KEY = process.env.BENCHMARK_KEY || '';
const METRICS_SECRET = process.env.METRICS_SECRET || '';
let authToken = process.env.AUTH_TOKEN || '';

const parsedBase = new URL(BASE_URL);
const client = parsedBase.protocol === 'https:' ? https : http;

// Read-only endpoints verified against backend/app.js and backend/routes/*
const PUBLIC_ENDPOINTS = [
  { name: 'GET /api/health/live', path: '/api/health/live', auth: false, weight: 10 },
  { name: 'GET /api/health/ready', path: '/api/health/ready', auth: false, weight: 10 }
];

const PROTECTED_ENDPOINTS = [
  { name: 'GET /api/market-rates', path: '/api/market-rates', auth: true, weight: 15 },
  { name: 'GET /api/auth/me', path: '/api/auth/me', auth: true, weight: 10 },
  { name: 'GET /api/bookings/my', path: '/api/bookings/my?page=1&limit=25', auth: true, weight: 10 },
  { name: 'GET /api/batches/my', path: '/api/batches/my?page=1&limit=25', auth: true, weight: 10 },
  { name: 'GET /api/admin/dashboard-summary', path: '/api/admin/dashboard-summary', auth: true, weight: 10 },
  { name: 'GET /api/admin/bookings', path: '/api/admin/bookings?page=1&limit=25', auth: true, weight: 10 },
  { name: 'GET /api/admin/users', path: '/api/admin/users?page=1&limit=25', auth: true, weight: 5 },
  { name: 'GET /api/admin/batches/history', path: '/api/admin/batches/history?page=1&limit=25', auth: true, weight: 5 },
  { name: 'GET /api/admin/vehicle-rentals', path: '/api/admin/vehicle-rentals?page=1&limit=25', auth: true, weight: 5 },
  { name: 'GET /api/admin/driver/entries', path: '/api/admin/driver/entries?page=1&limit=25', auth: true, weight: 5 },
  { name: 'GET /api/admin/driver/vehicles', path: '/api/admin/driver/vehicles?page=1&limit=25', auth: true, weight: 5 },
  { name: 'GET /api/admin/logs', path: '/api/admin/logs?page=1&limit=25', auth: true, weight: 5 }
];

function buildWeightedPool(endpoints) {
  const pool = [];
  for (const ep of endpoints) {
    for (let i = 0; i < ep.weight; i++) pool.push(ep);
  }
  return pool;
}

function httpRequest(method, reqPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve) => {
    const start = performance.now();
    const reqHeaders = {
      Accept: 'application/json',
      ...(BENCHMARK_KEY ? { 'x-benchmark-key': BENCHMARK_KEY } : {}),
      ...headers
    };
    if (body) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(body);
    }

    const req = client.request(
      {
        hostname: parsedBase.hostname,
        port: parsedBase.port || (parsedBase.protocol === 'https:' ? 443 : 80),
        path: reqPath,
        method,
        headers: reqHeaders,
        timeout: REQUEST_TIMEOUT_MS
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            durationMs: Math.round((performance.now() - start) * 100) / 100,
            timeout: false,
            error: null,
            body: raw
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve({
        status: 0,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
        timeout: true,
        error: 'timeout',
        body: ''
      });
    });

    req.on('error', (err) => {
      resolve({
        status: 0,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
        timeout: false,
        error: err.message,
        body: ''
      });
    });

    if (body) req.write(body);
    req.end();
  });
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx];
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchMetrics() {
  const headers = {};
  if (METRICS_SECRET) headers['x-metrics-secret'] = METRICS_SECRET;
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  const res = await httpRequest('GET', '/api/metrics', { headers });
  if (res.status === 200) {
    try {
      return JSON.parse(res.body);
    } catch {
      return null;
    }
  }
  return null;
}

async function runStage(vus, durationSec, pool) {
  const latencies = [];
  const byEndpoint = new Map();
  let totalRequests = 0;
  let status2xx = 0;
  let status4xx = 0;
  let status5xx = 0;
  let timeouts = 0;
  let networkErrors = 0;
  let aborted = false;

  const endTime = Date.now() + durationSec * 1000;
  const rampStepMs = vus > 1 ? Math.min(2000, durationSec * 200) / vus : 0;

  async function worker(id) {
    if (rampStepMs > 0) await sleep(id * rampStepMs);
    while (Date.now() < endTime && !aborted) {
      const ep = pool[Math.floor(Math.random() * pool.length)];
      const headers = ep.auth && authToken ? { Authorization: `Bearer ${authToken}` } : {};
      const res = await httpRequest('GET', ep.path, { headers });

      totalRequests += 1;
      latencies.push(res.durationMs);

      if (!byEndpoint.has(ep.name)) {
        byEndpoint.set(ep.name, { count: 0, errors: 0, latencies: [] });
      }
      const epStat = byEndpoint.get(ep.name);
      epStat.count += 1;
      epStat.latencies.push(res.durationMs);

      if (res.timeout) {
        timeouts += 1;
        epStat.errors += 1;
      } else if (res.error) {
        networkErrors += 1;
        epStat.errors += 1;
      } else if (res.status >= 200 && res.status < 300) {
        status2xx += 1;
      } else if (res.status >= 400 && res.status < 500) {
        status4xx += 1;
        epStat.errors += 1;
      } else if (res.status >= 500) {
        status5xx += 1;
        epStat.errors += 1;
      }

      if (totalRequests >= 20) {
        const failRate = (status5xx + timeouts + networkErrors) / totalRequests;
        if (failRate > MAX_ERROR_RATE) {
          aborted = true;
          break;
        }
      }

      if (THINK_TIME_MS > 0) await sleep(THINK_TIME_MS);
    }
  }

  const start = performance.now();
  await Promise.all(Array.from({ length: vus }, (_, i) => worker(i)));
  const elapsedSec = Math.max(0.1, (performance.now() - start) / 1000);

  latencies.sort((a, b) => a - b);
  const avgMs = latencies.length
    ? Math.round((latencies.reduce((a, b) => a + b, 0) / latencies.length) * 100) / 100
    : 0;

  const endpointSummary = [];
  for (const [name, s] of byEndpoint.entries()) {
    s.latencies.sort((a, b) => a - b);
    endpointSummary.push({
      endpoint: name,
      count: s.count,
      errors: s.errors,
      avgMs: Math.round((s.latencies.reduce((a, b) => a + b, 0) / s.latencies.length) * 100) / 100,
      p50Ms: percentile(s.latencies, 0.5),
      p95Ms: percentile(s.latencies, 0.95),
      p99Ms: percentile(s.latencies, 0.99)
    });
  }
  endpointSummary.sort((a, b) => b.p95Ms - a.p95Ms);

  return {
    vus,
    durationSec: Math.round(elapsedSec * 100) / 100,
    aborted,
    totalRequests,
    rps: Math.round((totalRequests / elapsedSec) * 100) / 100,
    avgMs,
    p50Ms: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
    p99Ms: percentile(latencies, 0.99),
    status2xx,
    status4xx,
    status5xx,
    timeouts,
    networkErrors,
    endpointSummary
  };
}

async function main() {
  const endpoints = authToken ? [...PUBLIC_ENDPOINTS, ...PROTECTED_ENDPOINTS] : PUBLIC_ENDPOINTS;
  const pool = buildWeightedPool(endpoints);

  const stageResults = [];
  let abortAll = false;

  for (const vus of STAGES) {
    if (abortAll) break;
    const beforeMetrics = await fetchMetrics();
    const stage = await runStage(vus, STAGE_DURATION_SEC, pool);
    const afterMetrics = await fetchMetrics();

    const dbQueriesDelta =
      beforeMetrics?.database?.queries && afterMetrics?.database?.queries
        ? afterMetrics.database.queries.totalQueries - beforeMetrics.database.queries.totalQueries
        : null;
    const slowQueriesDelta =
      beforeMetrics?.database?.queries && afterMetrics?.database?.queries
        ? afterMetrics.database.queries.slowQueries - beforeMetrics.database.queries.slowQueries
        : null;
    const failedQueriesDelta =
      beforeMetrics?.database?.queries && afterMetrics?.database?.queries
        ? afterMetrics.database.queries.failedQueries - beforeMetrics.database.queries.failedQueries
        : null;

    stageResults.push({
      ...stage,
      serverMetrics: afterMetrics
        ? {
            dbQueriesDelta,
            slowQueriesDelta,
            failedQueriesDelta,
            avgDbQueryDurationMs: afterMetrics.database?.queries?.avgDurationMs ?? null,
            maxDbQueryDurationMs: afterMetrics.database?.queries?.maxDurationMs ?? null,
            memory: afterMetrics.memory,
            eventLoopLag: afterMetrics.eventLoopLag,
            topEndpoints: afterMetrics.topEndpoints
          }
        : null
    });

    if (stage.aborted) {
      abortAll = true;
    } else if (COOLDOWN_SEC > 0) {
      await sleep(COOLDOWN_SEC * 1000);
    }
  }

  const report = {
    timestamp: new Date().toISOString(),
    target: BASE_URL,
    authenticated: Boolean(authToken),
    host: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      nodeVersion: process.version,
      cpuModel: os.cpus()?.[0]?.model || 'unknown',
      cpuCores: os.cpus()?.length || 0,
      totalRamGb: Math.round((os.totalmem() / 1024 ** 3) * 100) / 100
    },
    stageConfig: {
      stages: STAGES,
      stageDurationSec: STAGE_DURATION_SEC,
      cooldownSec: COOLDOWN_SEC,
      thinkTimeMs: THINK_TIME_MS,
      maxErrorRate: MAX_ERROR_RATE
    },
    stages: stageResults
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('LOAD_TEST_ERROR:', err.message);
  process.exit(1);
});
