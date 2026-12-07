const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const { protect } = require('../middleware/auth');
const Batch = require('../models/Batch');
const MarketRate = require('../models/MarketRate');
const { enrichBatch, clientVisibleBatchQuery, isBatchVisibleToClient } = require('../utils/batchCalc');
const { parsePagination, setPaginationHeaders } = require('../utils/pagination');

function dedupeVisibleBatches(batches) {
  const enriched = batches.map((b) => enrichBatch(b, null)).filter((b) => {
    const amount = Number(b.displayFinalAmount ?? b.estimatedValue ?? 0);
    return amount > 0;
  });

  const dateMap = new Map();
  enriched.forEach((b) => {
    const d = b.date ? String(b.date).split('T')[0] : String(b._id);
    const amount = Number(b.displayFinalAmount ?? b.estimatedValue ?? 0);
    const existing = dateMap.get(d);
    if (!existing || amount > Number(existing.displayFinalAmount ?? existing.estimatedValue ?? 0)) {
      dateMap.set(d, b);
    }
  });

  return Array.from(dateMap.values());
}

// GET /api/batches/my — { batches, totalKg } (only admin-priced entries)
router.get('/my', protect, async (req, res) => {
  try {
    const { hasExplicit, page, limit, skip } = parsePagination(req.query, {
      defaultLimit: 50,
      maxLimit: 100,
      fallbackLimit: 250
    });
    const visibleQuery = clientVisibleBatchQuery(req.user.id);
    const batches = await Batch.find(visibleQuery)
      .sort({ date: -1 })
      .limit(hasExplicit ? 250 : limit)
      .lean();

    const uniqueBatches = dedupeVisibleBatches(batches);
    const totalKg = Math.round(uniqueBatches.reduce((acc, b) => acc + (Number(b.goodSilkKg) || Number(b.quantityKg) || 0), 0) * 10) / 10;
    const pagedBatches = hasExplicit ? uniqueBatches.slice(skip, skip + limit) : uniqueBatches;
    setPaginationHeaders(res, { total: uniqueBatches.length, page, limit });

    res.json({
      batches: pagedBatches,
      totalKg,
      ...(hasExplicit ? { total: uniqueBatches.length, page, limit } : {})
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/batches/recent
router.get('/recent', protect, async (req, res) => {
  try {
    if (req.user.role !== 'user') {
      return res.status(403).json({ error: 'User clients only' });
    }
    const batches = await Batch.find(clientVisibleBatchQuery(req.user.id))
      .sort({ date: -1 })
      .limit(20)
      .lean();
    const uniqueBatches = dedupeVisibleBatches(batches).slice(0, 2);
    res.json(uniqueBatches);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/batches/stats
router.get('/stats', protect, async (req, res) => {
  try {
    if (req.user.role !== 'user') {
      return res.status(403).json({ error: 'User clients only' });
    }
    const visibleQuery = clientVisibleBatchQuery(req.user.id);
    const [totalBatches, agg] = await Promise.all([
      Batch.countDocuments(visibleQuery),
      Batch.aggregate([
        { $match: { ...visibleQuery, userId: new mongoose.Types.ObjectId(req.user.id) } },
        {
          $group: {
            _id: null,
            totalKg: { $sum: { $ifNull: ['$goodSilkKg', '$quantityKg'] } }
          }
        }
      ])
    ]);
    res.json({
      totalBatches,
      totalKg: Math.round((agg[0]?.totalKg || 0) * 10) / 10
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/batches/:id — batch detail with market rate
router.get('/:id', protect, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid batch ID' });
    }
    const batch = await Batch.findById(req.params.id);
    if (!batch) return res.status(404).json({ error: 'Batch not found' });

    const isAdmin = ['admin', 'master_admin'].includes(req.user.role);
    if (!isAdmin && String(batch.userId) !== String(req.user.id)) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    if (!isAdmin && !isBatchVisibleToClient(batch)) {
      return res.status(404).json({ error: 'Batch not available yet. Admin will add pricing soon.' });
    }

    const marketRate = await MarketRate.findOne({ date: batch.date });
    res.json({
      batch: enrichBatch(batch, marketRate),
      marketRate
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
