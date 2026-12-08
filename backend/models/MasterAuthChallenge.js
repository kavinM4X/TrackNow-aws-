const mongoose = require('mongoose');

const masterAuthChallengeSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    type: {
      type: String,
      enum: ['enrollment', 'webauthn_register', 'webauthn_auth'],
      required: true
    },
    challenge: { type: String, required: true, unique: true },
    used: { type: Boolean, default: false },
    expiresAt: { type: Date, required: true }
  },
  { timestamps: true }
);

masterAuthChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('MasterAuthChallenge', masterAuthChallengeSchema);
