const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const Booking = require('../models/Booking');
const Batch = require('../models/Batch');
const Log = require('../models/Log');
const cache = require('../utils/cache');

const LOCATIONS = ['Coimbatore', 'Mamballi', 'Ramnagar', 'Dharmapuri'];

function todayISO() {
  return new Date().toISOString().split('T')[0];
}

// GET /api/bookings/upcoming — next booking or existing farmer status (login gate)
router.get('/upcoming', protect, async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    const today = todayISO();
    const uid = req.user._id || req.user.id;
    
    // 1. Check for upcoming booking on or after today (non-cancelled)
    let booking = await Booking.findOne({
      userId: uid,
      status: { $ne: 'cancelled' },
      date: { $gte: today }
    })
      .sort({ date: 1 })
      .lean();

    // 2. If not found by date >= today, check if user has any active pending/confirmed/in_transit booking
    if (!booking) {
      booking = await Booking.findOne({
        userId: uid,
        status: { $in: ['pending', 'confirmed', 'in_transit'] }
      })
        .sort({ date: -1 })
        .lean();
    }

    // 3. If no active upcoming booking, check if user is an established farmer with previous bookings or batches
    if (!booking) {
      const lastBooking = await Booking.findOne({ userId: uid }).sort({ date: -1 }).lean();
      const hasBatch = await Batch.exists({ userId: uid });
      if (lastBooking || hasBatch) {
        return res.json({
          _id: lastBooking?._id || 'cleared',
          date: lastBooking?.date || today,
          status: lastBooking?.status || 'completed',
          location: lastBooking?.location || 'Coimbatore',
          isExistingFarmer: true
        });
      }
    }

    res.json(booking || null);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/bookings/my (auth required, for logged-in user)
const { parsePagination, setPaginationHeaders } = require('../utils/pagination');
router.get('/my', protect, async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, {
      defaultLimit: 50,
      maxLimit: 100,
      fallbackLimit: 50
    });
    const [total, bookings] = await Promise.all([
      Booking.countDocuments({ userId: req.user._id }),
      Booking.find({ userId: req.user._id })
        .sort({ date: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
    ]);
    setPaginationHeaders(res, { total, page, limit });
    res.json(bookings);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/bookings (auth required)
router.post('/', protect, async (req, res) => {
  try {
    const { date, location, quantityKg, notes } = req.body;
    const today = todayISO();

    if (!date || date < today) {
      return res.status(400).json({ error: 'Date must be today or in the future' });
    }
    if (!location || !LOCATIONS.includes(location)) {
      return res.status(400).json({ error: 'Please select a valid location' });
    }
    const qty = Number(quantityKg);
    if (!Number.isFinite(qty) || qty < 1) {
      return res.status(400).json({ error: 'Quantity must be at least 1 kg' });
    }

    const booking = await Booking.create({
      userId: req.user._id,
      userName: req.user.name,
      date,
      location,
      quantityKg: qty,
      notes: notes || ''
    });

    cache.delete('admin:stats');
    cache.delete('admin:batch-chart');
    cache.delete('admin:recent-bookings');

    try {
      await Log.create({
        userId: req.user._id,
        userName: req.user.name,
        action: `Created booking for ${date}`,
        type: 'click',
        page: 'booking'
      });
    } catch (logErr) {
      console.warn('Log create failed:', logErr.message);
    }

    res.status(201).json(booking);
  } catch (error) {
    console.error('POST /bookings error:', error);
    if (error.code === 11000) {
      return res.status(400).json({
        error: 'Could not save booking due to a database index conflict. Restart the API server and try again.'
      });
    }
    if (error.name === 'ValidationError') {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/bookings/:id (auth required, for user's own booking)
router.put('/:id', protect, async (req, res) => {
  try {
    const booking = await Booking.findOne({ _id: req.params.id, userId: req.user._id });
    if (!booking) return res.status(404).json({ error: 'Booking not found' });

    const { date, location, quantityKg, notes, status } = req.body;
    const updateFields = {};
    if (date !== undefined) {
      if (date < todayISO()) {
        return res.status(400).json({ error: 'Date must be today or in the future' });
      }
      updateFields.date = date;
    }
    if (location !== undefined) updateFields.location = location;
    if (quantityKg !== undefined) updateFields.quantityKg = quantityKg;
    if (notes !== undefined) updateFields.notes = notes;
    if (status === 'cancelled') updateFields.status = 'cancelled';

    const updated = await Booking.findByIdAndUpdate(
      req.params.id,
      updateFields,
      { new: true, runValidators: true }
    );

    cache.delete('admin:stats');
    cache.delete('admin:batch-chart');
    cache.delete('admin:recent-bookings');

    try {
      await Log.create({
        userId: req.user._id,
        userName: req.user.name,
        action: `Updated booking for ${date}`,
        type: 'click',
        page: 'booking'
      });
    } catch (logErr) {
      console.warn('Log create failed:', logErr.message);
    }

    res.json(updated);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
