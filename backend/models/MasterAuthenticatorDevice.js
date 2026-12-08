const mongoose = require('mongoose');

const masterAuthenticatorDeviceSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    deviceId: { type: String, required: true, unique: true, trim: true },
    deviceName: { type: String, default: 'Android Authenticator', trim: true },
    encryptedSecret: { type: String, required: true, select: false },
    isActive: { type: Boolean, default: true },
    enrolledAt: { type: Date, default: Date.now },
    lastUsedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

masterAuthenticatorDeviceSchema.index({ userId: 1, isActive: 1 });
masterAuthenticatorDeviceSchema.index({ userId: 1, enrolledAt: -1 });

module.exports = mongoose.model('MasterAuthenticatorDevice', masterAuthenticatorDeviceSchema);
