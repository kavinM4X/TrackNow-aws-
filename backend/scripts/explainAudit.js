/**
 * Offline / Staging Explain Audit Script
 * Runs explain("executionStats") on key queries to verify index usage and detect COLLSCAN.
 * Usage: node scripts/explainAudit.js (requires MONGODB_URI in backend/.env)
 */
require('dotenv').config();
const { connectDB, mongoose } = require('../db');
const Booking = require('../models/Booking');
const Batch = require('../models/Batch');
const DriverSilkEntry = require('../models/DriverSilkEntry');
const Log = require('../models/Log');
const User = require('../models/User');

function summarizeExplain(label, exp) {
  const stats = exp?.executionStats || {};
  const stage = exp?.queryPlanner?.winningPlan?.stage || exp?.queryPlanner?.winningPlan?.inputStage?.stage || 'UNKNOWN';
  return {
    query: label,
    winningPlan: stage,
    executionTimeMillis: stats.executionTimeMillis ?? null,
    totalKeysExamined: stats.totalKeysExamined ?? null,
    totalDocsExamined: stats.totalDocsExamined ?? null,
    nReturned: stats.nReturned ?? null
  };
}

async function run() {
  await connectDB();
  const checks = [
    ['User.find({ role: "user", isActive: true }).sort({ name: 1 })', User.find({ role: 'user', isActive: true }).sort({ name: 1 }).limit(50).explain('executionStats')],
    ['Booking.find({ status: "pending" }).sort({ date: -1 })', Booking.find({ status: 'pending' }).sort({ date: -1 }).limit(50).explain('executionStats')],
    ['Batch.find({}).sort({ date: -1 })', Batch.find({}).sort({ date: -1 }).limit(50).explain('executionStats')],
    ['DriverSilkEntry.find({ status: "pending" }).sort({ createdAt: -1 })', DriverSilkEntry.find({ status: 'pending' }).sort({ createdAt: -1 }).limit(50).explain('executionStats')],
    ['Log.find({ type: "login" }).sort({ timestamp: -1 })', Log.find({ type: 'login' }).sort({ timestamp: -1 }).limit(50).explain('executionStats')]
  ];

  const rows = await Promise.all(checks.map(async ([label, p]) => summarizeExplain(label, await p)));
  console.table(rows);
  await mongoose.connection.close();
}

run().catch((err) => {
  console.error('Explain audit failed:', err.message);
  process.exit(1);
});
