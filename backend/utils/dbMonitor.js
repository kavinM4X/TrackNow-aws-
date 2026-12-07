const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');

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

    if (meta.store) {
      meta.store.dbTimeMs += durationMs;
      meta.store.dbQueryCount += 1;
    }

    if (durationMs >= SLOW_QUERY_MS) {
      dbStats.slowQueries += 1;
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
