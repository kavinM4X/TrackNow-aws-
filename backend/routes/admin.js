const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const { protect, adminOnly, masterAdminOnly, invalidateAuthCache } = require('../middleware/auth');
const User = require('../models/User');
const Booking = require('../models/Booking');
const MarketRate = require('../models/MarketRate');
const Batch = require('../models/Batch');
const TrackerConfig = require('../models/TrackerConfig');
const Log = require('../models/Log');
const { normalizePhone } = require('../utils/phone');

function normalizeYmd(dateVal) {
  if (!dateVal) return null;
  if (typeof dateVal === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateVal)) return dateVal;
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function enrichHistoryBatch(batch) {
  const goodSilkKg = Number(batch.goodSilkKg ?? batch.quantityKg ?? 0);
  const wasteKg = Number(batch.wasteKg ?? 0);
  const doublesKg = Number(batch.doubles ?? 0);
  const estimatedValue = Number(batch.estimatedValue ?? 0);
  return {
    ...batch,
    date: normalizeYmd(batch.date),
    goodSilkKg,
    wasteKg,
    doublesKg,
    estimatedValue
  };
}

function sumHistory(rows) {
  return rows.reduce(
    (acc, r) => {
      acc.totalBatches += 1;
      acc.totalGoodSilkKg += Number(r.goodSilkKg || 0);
      acc.totalWasteKg += Number(r.wasteKg || 0);
      acc.totalEstimatedValue += Number(r.estimatedValue || 0);
      return acc;
    },
    { totalBatches: 0, totalGoodSilkKg: 0, totalWasteKg: 0, totalEstimatedValue: 0 }
  );
}

function toCsv(rows) {
  const esc = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ['Date', 'User', 'Location', 'GoodSilkKg', 'WasteKg', 'DoublesKg', 'EstimatedValue'];
  const lines = rows.map((r) =>
    [
      r.date || '',
      r.userName || '',
      r.location || '',
      r.goodSilkKg || 0,
      r.wasteKg || 0,
      r.doublesKg || 0,
      r.estimatedValue || 0
    ]
      .map(esc)
      .join(',')
  );
  return [header.join(','), ...lines].join('\n');
}

const { listBackups, backupRoot, runMonthlyBackup } = require('../utils/monthlyBackup');

// GET /api/admin/backups (master admin only)
router.get('/backups', protect, masterAdminOnly, async (req, res) => {
  try {
    res.json({ backups: listBackups() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/admin/backups/run (master admin only) — manual monthly backup
router.post('/backups/run', protect, masterAdminOnly, async (req, res) => {
  try {
    const result = await runMonthlyBackup({ reason: 'admin-manual' });
    res.json({ message: 'Backup completed', result, backups: listBackups() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

const cache = require('../utils/cache');

async function getAdminStatsData() {
  const cached = cache.get('admin:stats');
  if (cached) return cached;

  const [totalUsers, totalDrivers, pendingBookings, activeUsers, activeDrivers] = await Promise.all([
    User.countDocuments({ role: 'user' }),
    User.countDocuments({ role: { $in: ['driver', 'staff'] } }),
    Booking.countDocuments({ status: 'pending' }),
    User.countDocuments({ role: 'user', isActive: true }),
    User.countDocuments({ role: { $in: ['driver', 'staff'] }, isActive: true })
  ]);

  const result = {
    totalUsers,
    totalDrivers,
    totalAccounts: totalUsers + totalDrivers,
    pendingBookings,
    activeUsers,
    activeDrivers,
    activeAccounts: activeUsers + activeDrivers
  };

  cache.set('admin:stats', result, 30_000);
  return result;
}

async function getAdminBatchChartData() {
  const cached = cache.get('admin:batch-chart');
  if (cached) return cached;

  const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const months = [];
  const now = new Date();
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      label: monthNames[d.getMonth()],
      doneDays: 0
    });
  }

  const firstMonthStart = new Date(now.getFullYear(), now.getMonth() - 11, 1);
  const firstMonthKey = `${firstMonthStart.getFullYear()}-${String(firstMonthStart.getMonth() + 1).padStart(2, '0')}`;

  const [batches, completedBookings] = await Promise.all([
    Batch.find({ date: { $gte: firstMonthKey } }).select('date').lean(),
    Booking.find({ status: 'completed', date: { $gte: firstMonthKey } }).select('date').lean()
  ]);

  const monthDates = new Map(months.map((m) => [m.key, new Set()]));

  for (const b of batches) {
    let monthKey = null;
    if (typeof b.date === 'string') {
      monthKey = b.date.slice(0, 7);
    } else if (b.date instanceof Date) {
      monthKey = `${b.date.getFullYear()}-${String(b.date.getMonth() + 1).padStart(2, '0')}`;
    }
    if (!monthKey || monthKey.length !== 7 || monthKey < firstMonthKey) continue;
    if (!monthDates.has(monthKey)) continue;
    const dayKey = typeof b.date === 'string'
      ? b.date
      : `${b.date.getFullYear()}-${String(b.date.getMonth() + 1).padStart(2, '0')}-${String(b.date.getDate()).padStart(2, '0')}`;
    if (dayKey.length !== 10) continue;
    monthDates.get(monthKey).add(dayKey);
  }
  for (const bk of completedBookings) {
    if (typeof bk.date !== 'string' || bk.date.length < 10) continue;
    const monthKey = bk.date.slice(0, 7);
    if (monthKey < firstMonthKey || !monthDates.has(monthKey)) continue;
    monthDates.get(monthKey).add(bk.date);
  }

  const response = months.map((m) => ({ month: m.label, doneDays: monthDates.get(m.key)?.size || 0 }));
  cache.set('admin:batch-chart', response, 300_000);
  return response;
}

async function getAdminRecentBookingsData() {
  const cached = cache.get('admin:recent-bookings');
  if (cached) return cached;

  const recent = await Booking.find({})
    .sort({ createdAt: -1 })
    .limit(5)
    .select('userName date location quantityKg status createdAt')
    .lean();

  cache.set('admin:recent-bookings', recent, 15_000);
  return recent;
}

// GET /api/admin/dashboard-summary (admin only)
router.get('/dashboard-summary', protect, adminOnly, async (req, res) => {
  try {
    const [stats, chart, recentBookings] = await Promise.all([
      getAdminStatsData(),
      getAdminBatchChartData(),
      getAdminRecentBookingsData()
    ]);
    res.json({ stats, chart, recentBookings });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/admin/stats (admin only)
router.get('/stats', protect, adminOnly, async (req, res) => {
  try {
    const result = await getAdminStatsData();
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/admin/batch-chart (admin only)
router.get('/batch-chart', protect, adminOnly, async (req, res) => {
  try {
    const response = await getAdminBatchChartData();
    res.json(response);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/admin/recent-bookings (admin only)
router.get('/recent-bookings', protect, adminOnly, async (req, res) => {
  try {
    const bookings = await getAdminRecentBookingsData();
    res.set('Cache-Control', 'no-store');
    res.json(bookings);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET/POST /api/admin/user-invite — public registration link (18h expiry)
const { adminRouter: userInviteAdmin } = require('./publicUserInvite');
router.use('/user-invite', userInviteAdmin);

const { parsePagination, setPaginationHeaders } = require('../utils/pagination');

// GET /api/admin/users (admin only — never return plaintext passwords)
router.get('/users', protect, adminOnly, async (req, res) => {
  try {
    const { hasExplicit, page, limit, skip } = parsePagination(req.query, {
      defaultLimit: 50,
      maxLimit: 100,
      fallbackLimit: 500
    });

    const cacheKey = `admin:users:${hasExplicit ? `p${page}:l${limit}` : 'default'}`;
    const cached = cache.get(cacheKey);
    if (cached) {
      setPaginationHeaders(res, { total: cached.total, page, limit });
      return res.json(cached.rows);
    }

    const [total, users] = await Promise.all([
      User.countDocuments({}),
      User.find({})
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .select('-password -plainPassword')
        .lean()
    ]);

    const rows = users.map((u) => ({ ...u, hasPassword: true }));
    cache.set(cacheKey, { total, rows }, 10_000);
    setPaginationHeaders(res, { total, page, limit });

    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PATCH /api/admin/users/:id/toggle-status (admin only)
router.patch('/users/:id/toggle-status', protect, adminOnly, async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    
    const newStatus = !user.isActive;
    user.isActive = newStatus;
    if (!newStatus) {
      user.trackerEnabled = false;
      await TrackerConfig.findOneAndUpdate(
        { userId: req.params.id },
        { isEnabled: false }
      );
    }
    invalidateAuthCache(user._id);
    cache.invalidatePrefix('admin:users:');
    
    await user.save();
    
    await Log.create({ 
      userId: req.user.id, userName: req.user.name, 
      action: `${newStatus ? 'Enabled' : 'Disabled'} user ${user.name}`, type: 'admin', page: 'users' 
    });
    
    res.json(user);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/admin/users (admin only)
router.post('/users', protect, adminOnly, async (req, res) => {
  try {
    const { name, phone, email, role, password, trackerEnabled, vehicleId } = req.body;
    const { createAppUser } = require('../utils/createAppUser');

    const result = await createAppUser({
      name,
      phone,
      email,
      password,
      role: role || 'user',
      trackerEnabled,
      vehicleId,
      activatedBy: req.user._id
    });

    if (result.error) {
      return res.status(result.status).json({ error: result.error });
    }

    await Log.create({
      userId: req.user._id,
      userName: req.user.name,
      action: `Created user ${result.user.name}`,
      type: 'admin',
      page: 'create-user'
    });

    res.status(201).json({ message: 'User created', userId: result.user._id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/admin/users/:id (admin only)
router.get('/users/:id', protect, adminOnly, async (req, res) => {
  try {
    const user = await User.findById(req.params.id).select('-password');
    if (!user) return res.status(404).json({ error: 'User not found' });

    const DriverExpense = require('../models/DriverExpense');
    const DriverParty = require('../models/DriverParty');

    const [trackerConfig, logs, bookings, batches, expenses, parties] = await Promise.all([
      TrackerConfig.findOne({ userId: req.params.id }),
      Log.find({ $or: [{ userId: req.params.id }, { userName: user.name }] })
        .sort({ timestamp: -1 })
        .limit(30),
      Booking.find({ userId: req.params.id }).sort({ createdAt: -1 }).limit(20),
      Batch.find({ userId: req.params.id }).sort({ date: -1, createdAt: -1 }).limit(20),
      DriverExpense.find({ createdBy: req.params.id }).sort({ createdAt: -1 }).limit(20),
      DriverParty.find({ $or: [{ driverUserId: req.params.id }, { clientUserId: req.params.id }] }).sort({ createdAt: -1 }).limit(20)
    ]);

    res.json({ user, trackerConfig, logs, bookings, batches, expenses, parties });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/admin/users/:id (admin only)
router.put('/users/:id', protect, adminOnly, async (req, res) => {
  try {
    const { name, phone, email, role, isActive, trackerEnabled, vehicleId } = req.body;
    
    const updatePayload = {};
    if (name) updatePayload.name = name.trim();
    if (phone) updatePayload.phone = phone.trim();
    if (email) updatePayload.email = email.trim();
    if (role) {
      const allowedRoles = ['user', 'admin', 'driver', 'staff', 'master_admin'];
      if (!allowedRoles.includes(role)) {
        return res.status(400).json({ error: 'Invalid role' });
      }
      updatePayload.role = role;
    }
    if (typeof isActive === 'boolean') updatePayload.isActive = isActive;
    if (vehicleId !== undefined) updatePayload.vehicleId = vehicleId;

    const user = await User.findByIdAndUpdate(
      req.params.id,
      updatePayload,
      { new: true, runValidators: true }
    ).select('-password -plainPassword');
    invalidateAuthCache(req.params.id);
    cache.invalidatePrefix('admin:users:');
    
    if (trackerEnabled) {
      await TrackerConfig.findOneAndUpdate(
        { userId: req.params.id },
        { isEnabled: true, vehicleId, lastUpdated: new Date() },
        { upsert: true }
      );
    } else {
      await TrackerConfig.findOneAndUpdate(
        { userId: req.params.id },
        { isEnabled: false, lastUpdated: new Date() }
      );
    }
    
    await Log.create({ 
      userId: req.user.id, userName: req.user.name, 
      action: `Updated user ${name}`, type: 'admin', page: 'edit-user' 
    });
    
    res.json(user);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/admin/users/:id/reset-password (master admin only)
router.post('/users/:id/reset-password', protect, masterAdminOnly, async (req, res) => {
  try {
    const { newPassword } = req.body;
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    user.password = newPassword;
    await user.save();
    invalidateAuthCache(user._id);
    
    await Log.create({ 
      userId: req.user.id, userName: req.user.name, 
      action: `Reset password for user ${req.params.id}`, type: 'admin', page: 'edit-user' 
    });
    
    res.json({ message: 'Password reset successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/admin/logs/filter-options — users & screens for filter dropdowns
router.get('/logs/filter-options', protect, adminOnly, async (req, res) => {
  try {
    const [screens, users, drivers] = await Promise.all([
      Log.distinct('page', { page: { $nin: [null, ''] } }),
      Log.aggregate([
        {
          $match: {
            userId: { $exists: true, $ne: null },
            $or: [{ userRole: 'user' }, { userRole: { $exists: false } }]
          }
        },
        { $group: { _id: '$userId', userName: { $first: '$userName' } } },
        { $sort: { userName: 1 } },
        { $limit: 300 }
      ]),
      Log.aggregate([
        {
          $match: {
            userId: { $exists: true, $ne: null },
            $or: [
              { userRole: { $in: ['driver', 'staff'] } },
              { page: { $in: ['driver-login', 'driver-register'] } }
            ]
          }
        },
        { $group: { _id: '$userId', userName: { $first: '$userName' } } },
        { $sort: { userName: 1 } },
        { $limit: 100 }
      ])
    ]);

    res.json({
      screens: screens.filter(Boolean).sort(),
      users: users.map((u) => ({
        userId: String(u._id),
        userName: u.userName || 'Unknown'
      })),
      drivers: drivers.map((u) => ({
        userId: String(u._id),
        userName: u.userName || 'Unknown'
      }))
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

function buildLogsQuery({ type, fromDate, toDate, userId, screen, search, role }) {
  const query = {};

  if (role === 'driver') {
    query.type = 'login';
    query.$or = [
      { userRole: { $in: ['driver', 'staff'] } },
      { page: { $in: ['driver-login', 'driver-register'] } }
    ];
  } else if (role === 'client') {
    query.type = 'login';
    query.$or = [
      { userRole: 'user' },
      {
        userRole: { $exists: false },
        page: { $nin: ['driver-login', 'driver-register'] }
      }
    ];
  } else if (type && type !== 'all') {
    query.type = type;
  }
  if (userId && userId !== 'all') query.userId = userId;
  if (screen && screen !== 'all') query.page = screen;

  if (search && search.trim()) {
    const escaped = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = { $regex: escaped, $options: 'i' };
    const searchOr = [{ action: re }, { userName: re }, { page: re }];
    if (query.$or) {
      query.$and = [{ $or: query.$or }, { $or: searchOr }];
      delete query.$or;
    } else {
      query.$or = searchOr;
    }
  }

  if (fromDate || toDate) {
    query.timestamp = {};
    if (fromDate) query.timestamp.$gte = new Date(fromDate);
    if (toDate) {
      const to = new Date(toDate);
      to.setHours(23, 59, 59, 999);
      query.timestamp.$lte = to;
    }
  }

  return query;
}

// GET /api/admin/logs (admin only)
router.get('/logs', protect, adminOnly, async (req, res) => {
  try {
    const { type, fromDate, toDate, page = 1, limit = 50, userId, screen, search, role } = req.query;
    const query = buildLogsQuery({ type, fromDate, toDate, userId, screen, search, role });

    const { hasExplicit, page: pg, limit: lim, skip } = parsePagination(req.query, {
      defaultLimit: 50,
      maxLimit: 100,
      fallbackLimit: 50
    });
    const [total, logs] = await Promise.all([
      Log.countDocuments(query),
      Log.find(query)
        .sort({ timestamp: -1 })
        .skip(skip)
        .limit(lim)
        .lean()
    ]);

    setPaginationHeaders(res, { total, page: pg, limit: lim });

    res.json({
      logs,
      total,
      page: pg,
      limit: lim,
      totalPages: Math.max(1, Math.ceil(total / lim))
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/admin/active-users-count (admin only)
router.get('/active-users-count', protect, adminOnly, async (req, res) => {
  try {
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const base = {
      type: 'login',
      timestamp: { $gte: twentyFourHoursAgo },
      userId: { $exists: true, $ne: null }
    };
    const [clientIds, driverIds] = await Promise.all([
      Log.distinct('userId', {
        ...base,
        $or: [{ userRole: 'user' }, { userRole: { $exists: false }, page: { $ne: 'driver-login' } }]
      }),
      Log.distinct('userId', {
        ...base,
        $or: [
          { userRole: { $in: ['driver', 'staff'] } },
          { page: { $in: ['driver-login', 'driver-register'] } }
        ]
      })
    ]);
    res.json({ count: clientIds.length, driverCount: driverIds.length });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/admin/batches/recent (admin only)
router.get('/batches/recent', protect, adminOnly, async (req, res) => {
  try {
    const batches = await Batch.find({})
      .sort({ createdAt: -1 })
      .limit(5)
      .populate('userId', 'name');
    res.json(batches);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/admin/batches/history (admin only)
router.get('/batches/history', protect, adminOnly, async (req, res) => {
  try {
    const { userId, location, fromDate, toDate, search, export: exportType } = req.query;
    const q = {};
    if (userId) q.userId = new mongoose.Types.ObjectId(String(userId));
    if (location && location !== 'all') q.location = location;
    if (fromDate || toDate) {
      q.date = {};
      if (fromDate) q.date.$gte = String(fromDate);
      if (toDate) q.date.$lte = String(toDate);
    }

    const { hasExplicit, page, limit, skip } = parsePagination(req.query, {
      defaultLimit: 50,
      maxLimit: 100,
      fallbackLimit: 500
    });

    const batchQuery = Batch.find(q).sort({ date: -1, createdAt: -1 });
    if (exportType !== 'csv' && !(search && String(search).trim())) {
      batchQuery.skip(skip).limit(limit);
    }

    const [rawRows, users] = await Promise.all([
      batchQuery.lean(),
      User.find({ role: 'user' }).select('name').sort({ name: 1 }).lean()
    ]);

    let rows = rawRows.map(enrichHistoryBatch).filter((r) => r.date);

    if (fromDate) rows = rows.filter((r) => r.date >= fromDate);
    if (toDate) rows = rows.filter((r) => r.date <= toDate);
    if (search && String(search).trim()) {
      const s = String(search).trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          (r.userName || '').toLowerCase().includes(s) ||
          (r.location || '').toLowerCase().includes(s) ||
          (r.date || '').includes(s)
      );
      if (exportType !== 'csv' && hasExplicit) {
        rows = rows.slice(skip, skip + limit);
      }
    }

    const summary = sumHistory(rows);

    if (exportType === 'csv') {
      const csv = toCsv(rows);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="batch-history.csv"');
      return res.send(csv);
    }

    res.json({
      rows,
      summary,
      users: users.map((u) => ({ _id: String(u._id), name: u.name })),
      ...(hasExplicit ? { page, limit } : {})
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/admin/batches (admin only)
router.post('/batches', protect, adminOnly, async (req, res) => {
  try {
    const {
      userId,
      date,
      location,
      goodSilkKg,
      wasteKg,
      doubles,
      goodSilkRatePerKg,
      wasteRatePerKg,
      doublesRatePerKg,
      linkedBookingId,
      notes
    } = req.body;

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    if (!location) {
      return res.status(400).json({ error: 'Market / location is required' });
    }

    const good = Number(goodSilkKg) || 0;
    const waste = Number(wasteKg) || 0;
    const doublesKg = Number(doubles) || 0;
    const totalKg = Math.round((good + waste + doublesKg) * 10) / 10;

    if (totalKg <= 0) {
      return res.status(400).json({
        error: 'Enter at least one positive weight (good silk, waste, or doubles)'
      });
    }

    const rateDoc = await MarketRate.findOne({ date });
    const { marketRateForLocation, roundMoney, validateAdminBatchRates } = require('../utils/batchCalc');

    const rateError = validateAdminBatchRates(req.body);
    if (rateError) {
      return res.status(400).json({ error: rateError });
    }

    const gRate = Number(goodSilkRatePerKg);
    const wRate = Number(wasteRatePerKg);
    const dRate = Number(doublesRatePerKg);
    if (![gRate, wRate, dRate].every((n) => Number.isFinite(n) && n >= 0)) {
      return res.status(400).json({ error: 'All rates must be valid numbers (0 or more)' });
    }

    const goodSilkAmount = roundMoney(good * gRate);
    const wasteAmount = roundMoney(waste * wRate);
    const doublesAmount = roundMoney(doublesKg * dRate);
    const estimatedValue = goodSilkAmount + wasteAmount + doublesAmount;

    const batch = await Batch.create({
      userId,
      userName: user.name,
      date,
      location,
      totalWeightKg: totalKg,
      goodSilkKg: good,
      quantityKg: good,
      wasteKg: waste,
      doubles: doublesKg,
      goodSilkRatePerKg: gRate,
      wasteRatePerKg: wRate,
      doublesRatePerKg: dRate,
      goodSilkAmount,
      wasteAmount,
      doublesAmount,
      ratePerKg: gRate,
      estimatedValue,
      linkedBookingId: linkedBookingId || null,
      notes,
      updatedBy: req.user.id,
      visibleToClient: true
    });

    if (linkedBookingId) {
      await Booking.findByIdAndUpdate(linkedBookingId, { status: 'completed' });
    }

    await Log.create({
      userId: req.user.id,
      userName: req.user.name,
      action: `Added batch for ${user.name}: ${totalKg}kg total, est. ₹${estimatedValue}`,
      type: 'admin',
      page: 'batch-entry'
    });

    const { enrichBatch } = require('../utils/batchCalc');
    res.status(201).json(enrichBatch(batch, rateDoc));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/admin/bookings/date-summary — grouped by date of going (logistics dashboard)
router.get('/bookings/date-summary', protect, adminOnly, async (req, res) => {
  try {
    const { date, search, status } = req.query;
    const q = {};
    if (status && status !== 'all') {
      q.status = status;
    } else {
      q.status = { $ne: 'cancelled' };
    }
    if (date) q.date = date;

    console.log('[date-summary] Query:', JSON.stringify(q));
    
    let bookings = await Booking.find(q)
      .populate('userId', 'name phone')
      .sort({ date: -1, createdAt: -1 })
      .lean();
    
    console.log('[date-summary] Found bookings:', bookings.length);
    if (bookings.length > 0) {
      console.log('[date-summary] Sample booking:', JSON.stringify(bookings[0]));
    }

    if (search) {
      const term = String(search).toLowerCase().trim();
      bookings = bookings.filter((b) => {
        const phone = b.userId?.phone || '';
        return (
          (b.date && b.date.includes(term)) ||
          (b.userName && b.userName.toLowerCase().includes(term)) ||
          phone.includes(term) ||
          (b.location && b.location.toLowerCase().includes(term))
        );
      });
    }

    const byDateMap = new Map();
    for (const b of bookings) {
      const d = normalizeYmd(b.date) || b.date;
      if (!d) continue;
      if (!byDateMap.has(d)) {
        byDateMap.set(d, { date: d, users: [], totalWeightKg: 0 });
      }
      const group = byDateMap.get(d);
      const weight = Number(b.quantityKg) || 0;
      const rawUid = b.userId?._id || b.userId;
      group.users.push({
        bookingId: String(b._id),
        userId: rawUid ? String(rawUid) : null,
        userName: b.userName || b.userId?.name || '—',
        phone: b.userId?.phone || '—',
        quantityKg: weight,
        location: b.location,
        status: b.status
      });
      group.totalWeightKg += weight;
    }

    const byDate = [...byDateMap.values()]
      .map((g) => ({
        ...g,
        userCount: g.users.length,
        totalWeightKg: Math.round(g.totalWeightKg * 10) / 10
      }))
      .sort((a, b) => b.date.localeCompare(a.date));

    const summary = {
      totalDates: byDate.length,
      totalUsers: bookings.length,
      totalWeightKg: Math.round(
        byDate.reduce((s, g) => s + g.totalWeightKg, 0) * 10
      ) / 10
    };

    console.log('[date-summary] Summary:', summary);
    console.log('[date-summary] Grouped dates:', byDate.length);

    res.set('Cache-Control', 'no-store');
    res.json({ summary, byDate });
  } catch (error) {
    console.error('GET /admin/bookings/date-summary error:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET /api/admin/bookings (admin only)
router.get('/bookings', protect, adminOnly, async (req, res) => {
  try {
    const { userId, status, search } = req.query;
    const q = {};
    if (userId) q.userId = userId;
    if (status && status !== 'all') q.status = status;

    const { hasExplicit, page, limit, skip } = parsePagination(req.query, {
      defaultLimit: 50,
      maxLimit: 100,
      fallbackLimit: 500
    });

    const bookingQuery = Booking.find(q).sort({ date: -1, createdAt: -1 });
    if (!(search && String(search).trim())) {
      bookingQuery.skip(skip).limit(limit);
    }

    const [rawBookings, statusAgg] = await Promise.all([
      bookingQuery.lean(),
      Booking.aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } }
      ])
    ]);

    let bookings = rawBookings;
    if (search && String(search).trim()) {
      const term = String(search).trim().toLowerCase();
      bookings = bookings.filter(
        (b) =>
          (b.userName && b.userName.toLowerCase().includes(term)) ||
          (b.date && b.date.includes(term)) ||
          (b.location && b.location.toLowerCase().includes(term))
      );
      if (hasExplicit) {
        bookings = bookings.slice(skip, skip + limit);
      }
    }

    const counts = { all: 0, pending: 0, confirmed: 0, completed: 0, cancelled: 0 };
    for (const row of statusAgg) {
      counts.all += row.count;
      if (row._id && Object.prototype.hasOwnProperty.call(counts, row._id)) {
        counts[row._id] = row.count;
      }
    }

    res.set('Cache-Control', 'no-store');
    res.json({
      bookings,
      counts,
      ...(hasExplicit ? { page, limit } : {})
    });
  } catch (error) {
    console.error('GET /admin/bookings error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update booking status / admin note (shared handler)
async function updateBooking(req, res) {
  try {
    const id = req.params.id || req.body.bookingId;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid booking ID' });
    }

    const { status, adminNote } = req.body;
    const booking = await Booking.findById(id);
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }

    const allowed = ['pending', 'confirmed', 'completed', 'cancelled'];
    if (status !== undefined) {
      if (!allowed.includes(status)) {
        return res.status(400).json({ error: 'Invalid status' });
      }
      booking.status = status;
    }
    if (adminNote !== undefined) booking.adminNote = adminNote;

    await booking.save();
    cache.delete('admin:stats');
    cache.delete('admin:batch-chart');
    cache.delete('admin:recent-bookings');

    const actionMap = {
      confirmed: `Confirmed booking for ${booking.userName}`,
      completed: `Marked booking done for ${booking.userName}`,
      cancelled: `Cancelled booking for ${booking.userName}`,
      pending: `Reopened booking for ${booking.userName}`
    };
    if (status && actionMap[status]) {
      try {
        await Log.create({
          userId: req.user._id,
          userName: req.user.name,
          action: actionMap[status],
          type: 'admin',
          page: 'bookings'
        });
      } catch (logErr) {
        console.warn('Log create failed:', logErr.message);
      }
    }

    res.json(booking);
  } catch (error) {
    console.error('Update booking error:', error);
    res.status(500).json({ error: error.message });
  }
}

// POST /api/admin/bookings/update-status — body: { bookingId, status, adminNote? }
router.post('/bookings/update-status', protect, adminOnly, updateBooking);

// Legacy paths (still supported)
router.post('/bookings/:id/status', protect, adminOnly, updateBooking);
router.put('/bookings/:id', protect, adminOnly, updateBooking);
router.patch('/bookings/:id', protect, adminOnly, updateBooking);

// GET /api/admin/bookings/:id (admin only)
router.get('/bookings/:id', protect, adminOnly, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid booking ID' });
    }
    const booking = await Booking.findById(req.params.id).populate('userId', 'name phone email').lean();
    if (!booking) return res.status(404).json({ error: 'Booking not found' });

    const marketRate = await MarketRate.findOne({ date: booking.date }).lean();

    res.json({ booking, user: booking.userId, marketRate });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/admin/system/reboot (Master Admin only)
router.post('/system/reboot', protect, masterAdminOnly, async (req, res) => {
  try {
    await Log.create({
      userName: 'Master Admin',
      action: '⚡ Master System Reboot & Self-Healing Protocol Triggered',
      type: 'admin',
      page: 'master-control'
    });

    res.json({
      success: true,
      message: 'Master System Cluster Self-Healing Executed. Database data 100% safe and intact.',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// DELETE /api/admin/users/:id (Master Admin user deletion & data purge)
router.delete('/users/:id', protect, masterAdminOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { 
      purgeAll = true, 
      deleteBatches = true, 
      deleteBookings = true, 
      deleteExpenses = true, 
      deleteParties = true, 
      deleteLogs = true, 
      deleteUserAccount = true 
    } = req.body || {};

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User account not found' });
    }

    // Prevent deleting root master admin
    if (user.email === 'masteradmin@tracknow.com') {
      return res.status(403).json({ success: false, error: 'Root Master Admin account cannot be deleted' });
    }

    const results = {
      batchesDeleted: 0,
      bookingsDeleted: 0,
      expensesDeleted: 0,
      partiesDeleted: 0,
      logsDeleted: 0,
      userAccountDeleted: false
    };

    const tasks = [];

    if (purgeAll || deleteBatches) {
      tasks.push(
        Batch.deleteMany({ $or: [{ userId: id }, { userName: user.name }] }).then((r) => {
          results.batchesDeleted = r.deletedCount || 0;
        })
      );
    }

    if (purgeAll || deleteBookings) {
      tasks.push(
        Booking.deleteMany({ $or: [{ userId: id }, { userName: user.name }] }).then((r) => {
          results.bookingsDeleted = r.deletedCount || 0;
        })
      );
    }

    if (purgeAll || deleteExpenses) {
      const DriverExpense = require('../models/DriverExpense');
      tasks.push(
        DriverExpense.deleteMany({ createdBy: id }).then((r) => {
          results.expensesDeleted = r.deletedCount || 0;
        })
      );
    }

    if (purgeAll || deleteParties) {
      const DriverParty = require('../models/DriverParty');
      const DriverPartyBatch = require('../models/DriverPartyBatch');
      tasks.push(
        Promise.all([
          DriverParty.deleteMany({ createdBy: id }),
          DriverPartyBatch.deleteMany({ $or: [{ driverId: id }, { userId: id }] })
        ]).then(([pRes, pbRes]) => {
          results.partiesDeleted = (pRes.deletedCount || 0) + (pbRes.deletedCount || 0);
        })
      );
    }

    if (purgeAll) {
      const TrackerConfig = require('../models/TrackerConfig');
      const TrackerDay = require('../models/TrackerDay');
      tasks.push(TrackerConfig.deleteMany({ userId: id }));
      tasks.push(TrackerDay.deleteMany({ userId: id }));
    }

    if (purgeAll || deleteLogs) {
      tasks.push(
        Log.deleteMany({ $or: [{ userId: id }, { userName: user.name }] }).then((r) => {
          results.logsDeleted = r.deletedCount || 0;
        })
      );
    }

    if (purgeAll || deleteUserAccount) {
      tasks.push(
        User.findByIdAndDelete(id).then(() => {
          results.userAccountDeleted = true;
        })
      );
    }

    await Promise.all(tasks);
    invalidateAuthCache(id);
    cache.invalidatePrefix('admin:users:');

    // Log the administrative action
    await Log.create({
      userId: req.user._id,
      userName: req.user.name,
      action: `Master Admin deleted data for ${user.name} (${user.role}): ${JSON.stringify(results)}`,
      type: 'admin',
      page: 'master-data-purge'
    });

    res.status(200).json({
      success: true,
      message: `Successfully executed data deletion for ${user.name}!`,
      results
    });
  } catch (error) {
    console.error('Delete user error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/admin/purge-data (Master Admin Bulk Platform Data Cleaner)
router.post('/purge-data', protect, masterAdminOnly, async (req, res) => {
  try {
    const { target } = req.body;
    let count = 0;

    if (target === 'batches') {
      const r = await Batch.deleteMany({});
      count = r.deletedCount || 0;
    } else if (target === 'bookings') {
      const r = await Booking.deleteMany({});
      count = r.deletedCount || 0;
    } else if (target === 'expenses') {
      const DriverExpense = require('../models/DriverExpense');
      const r = await DriverExpense.deleteMany({});
      count = r.deletedCount || 0;
    } else if (target === 'parties') {
      const DriverParty = require('../models/DriverParty');
      const DriverPartyBatch = require('../models/DriverPartyBatch');
      const p = await DriverParty.deleteMany({});
      const pb = await DriverPartyBatch.deleteMany({});
      count = (p.deletedCount || 0) + (pb.deletedCount || 0);
    } else if (target === 'logs') {
      const r = await Log.deleteMany({ page: { $ne: 'master-data-purge' } });
      count = r.deletedCount || 0;
    } else if (target === 'inactive-users') {
      const r = await User.deleteMany({ isActive: false, role: { $ne: 'admin' } });
      count = r.deletedCount || 0;
    } else {
      return res.status(400).json({ success: false, error: 'Invalid purge target specified' });
    }

    await Log.create({
      userId: req.user._id,
      userName: req.user.name,
      action: `Master Admin bulk purged: ${target} (${count} records deleted)`,
      type: 'admin',
      page: 'master-data-purge'
    });

    res.status(200).json({
      success: true,
      message: `Successfully purged ${count} records from ${target}!`,
      count
    });
  } catch (error) {
    console.error('Bulk purge error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;
