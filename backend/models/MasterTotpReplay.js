const mongoose = require('mongoose');

const masterTotpReplaySchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true }
  },
  { timestamps: true }
);

masterTotpReplaySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('MasterTotpReplay', masterTotpReplaySchema);
