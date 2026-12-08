const mongoose = require('mongoose');

const masterWebAuthnCredentialSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    credentialID: { type: String, required: true, unique: true },
    publicKey: { type: String, required: true },
    counter: { type: Number, default: 0 },
    transports: { type: [String], default: [] },
    deviceName: { type: String, default: 'Web Passkey', trim: true },
    lastUsedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

module.exports = mongoose.model('MasterWebAuthnCredential', masterWebAuthnCredentialSchema);
