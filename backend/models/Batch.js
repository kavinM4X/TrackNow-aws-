const mongoose = require('mongoose');

const batchSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  userName: String,
  date: {
    type: String,
    required: true
  }, // YYYY-MM-DD
  location: {
    type: String,
    enum: ['Coimbatore', 'Mamballi', 'Ramnagar', 'Dharmapuri']
  },
  /** Sum of good + waste + doubles (kg) */
  totalWeightKg: {
    type: Number,
    required: true
  },
  goodSilkKg: {
    type: Number,
    required: true
  },
  /** @deprecated — same as goodSilkKg for charts */
  quantityKg: { type: Number },
  wasteKg: {
    type: Number,
    default: 0
  },
  doubles: {
    type: Number,
    default: 0
  },
  /** Manual ₹/kg per category */
  goodSilkRatePerKg: Number,
  wasteRatePerKg: Number,
  doublesRatePerKg: Number,
  goodSilkAmount: Number,
  wasteAmount: Number,
  doublesAmount: Number,
  lotQty: Number,
  lotPrice: Number,
  lotAmount: Number,
  /** Primary / legacy reference rate (often = good silk rate) */
  ratePerKg: Number,
  estimatedValue: Number,
  linkedBookingId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Booking'
  },
  notes: String,
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  /** Shown on client dashboard / history only after admin saves pricing */
  visibleToClient: {
    type: Boolean,
    default: false
  },
  vehicleRental: {
    sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'VehicleRentalSession' },
    ownerName: String,
    ratePerKg: Number,
    rentalDeduction: Number,
    netSilkValue: Number,
    finalAmount: Number
  },
  driverSilkEntryId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'DriverSilkEntry'
  }
}, { timestamps: true });

batchSchema.index({ userId: 1, date: -1 });
batchSchema.index({ userId: 1, visibleToClient: 1, date: -1 });
batchSchema.index({ date: -1 });
batchSchema.index({ linkedBookingId: 1 });

module.exports = mongoose.model('Batch', batchSchema);
