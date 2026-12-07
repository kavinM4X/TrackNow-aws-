const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
const { client, register } = require('./promRegistry');

const mongoQueriesTotal = new client.Counter({
  name: 'tracknow_mongodb_queries_total',
  help: 'Total MongoDB commands executed by TrackNow backend',
  labelNames: ['command', 'collection'],
  registers: [register]
});

const mongoQueryDurationSeconds = new client.Histogram({
  name: 'tracknow_mongodb_query_duration_seconds',
  help: 'MongoDB command execution duration in seconds',
  labelNames: ['command', 'collection'],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register]
});

const mongoSlowQueriesTotal = new client.Counter({
  name: 'tracknow_mongodb_slow_queries_total',
  help: 'Total MongoDB slow queries exceeding SLOW_QUERY_MS',
  labelNames: ['command', 'collection'],
  registers: [register]
});

const mongoFailedQueriesTotal = new client.Counter({
  name: 'tracknow_mongodb_failed_queries_total',
  help: 'Total failed MongoDB commands',
  labelNames: ['command', 'collection'],
  registers: [register]
});

const requestContext = new AsyncLocalStorage();

const DATA_COMMANDS = new Set([
  'find',
  'aggregate',
  'insert',
  'update',
  'delete',
  'findAndModify',
  'count',
  'distinct',
  'getMore'
]);

const SLOW_QUERY_MS = Number(process.env.SLOW_QUERY_MS) || 100;
const MAX_SLOW_HISTORY = 50;

const inflight = new Map();
const slowHistory = [];
const dbStats = {
  totalQueries: 0,
  slowQueries: 0,
  failedQueries: 0,
  totalDurationMs: 0,
  maxDurationMs: 0
};

function runWithRequestContext(endpoint, fn) {
  return requestContext.run({ endpoint, dbTimeMs: 0, dbQueryCount: 0 }, fn);
}

function getRequestDbStats() {
  return requestContext.getStore() || null;
}

function extractCollection(event) {
  const cmd = event.command || {};
  const val = cmd[event.commandName];
  return typeof val === 'string' ? val : 'unknown';
}

function attachDbCommandMonitor(client) {
  if (!client || client.__tracknowMonitored) return;
  client.__tracknowMonitored = true;

  client.on('commandStarted', (event) => {
    if (!DATA_COMMANDS.has(event.commandName)) return;
    inflight.set(event.requestId, {
      start: performance.now(),
      command: event.commandName,
      collection: extractCollection(event),
      store: requestContext.getStore() || null
    });
  });

  client.on('commandSucceeded', (event) => {
    const meta = inflight.get(event.requestId);
    if (!meta) return;
    inflight.delete(event.requestId);

    const durationMs = Math.round((performance.now() - meta.start) * 100) / 100;
    dbStats.totalQueries += 1;
    dbStats.totalDurationMs += durationMs;
    if (durationMs > dbStats.maxDurationMs) dbStats.maxDurationMs = durationMs;

    mongoQueriesTotal.inc({ command: meta.command, collection: meta.collection });
    mongoQueryDurationSeconds.observe({ command: meta.command, collection: meta.collection }, durationMs / 1000);

    if (meta.store) {
      meta.store.dbTimeMs += durationMs;
      meta.store.dbQueryCount += 1;
    }

    if (durationMs >= SLOW_QUERY_MS) {
      dbStats.slowQueries += 1;
      mongoSlowQueriesTotal.inc({ command: meta.command, collection: meta.collection });
      const entry = {
        timestamp: new Date().toISOString(),
        endpoint: meta.store?.endpoint || 'background',
        command: meta.command,
        collection: meta.collection,
        durationMs
      };
      slowHistory.push(entry);
      if (slowHistory.length > MAX_SLOW_HISTORY) slowHistory.shift();
      console.warn(
        `[SLOW QUERY] ${entry.command} on ${entry.collection} took ${entry.durationMs}ms (endpoint: ${entry.endpoint})`
      );
    }
  });

  client.on('commandFailed', (event) => {
    const meta = inflight.get(event.requestId);
    if (!meta) return;
    inflight.delete(event.requestId);
    dbStats.failedQueries += 1;
    mongoFailedQueriesTotal.inc({ command: meta.command, collection: meta.collection });
  });
}

function getDbMetrics() {
  const avgDurationMs =
    dbStats.totalQueries > 0
      ? Math.round((dbStats.totalDurationMs / dbStats.totalQueries) * 100) / 100
      : 0;
  return {
    slowThresholdMs: SLOW_QUERY_MS,
    totalQueries: dbStats.totalQueries,
    slowQueries: dbStats.slowQueries,
    failedQueries: dbStats.failedQueries,
    avgDurationMs,
    maxDurationMs: dbStats.maxDurationMs,
    recentSlowQueries: slowHistory.slice(-10)
  };
}

module.exports = {
  attachDbCommandMonitor,
  runWithRequestContext,
  getRequestDbStats,
  getDbMetrics
};
