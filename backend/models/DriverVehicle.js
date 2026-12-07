const mongoose = require('mongoose');

const driverVehicleSchema = new mongoose.Schema(
  {
    vehicleNumber: { type: String, required: true, trim: true, uppercase: true },
    driverName: { type: String, required: true, trim: true },
    driverUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    city: {
      type: String,
      enum: ['Coimbatore', 'Ramnagar', 'Mamballi', 'Dharmapuri']
    },
    tripLeg: { type: String, enum: ['go', 'come'], default: 'go' },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' }
  },
  { timestamps: true }
);

driverVehicleSchema.index({ status: 1, driverUserId: 1 });
driverVehicleSchema.index({ driverUserId: 1, status: 1, updatedAt: -1 });
driverVehicleSchema.index({ vehicleNumber: 1 });

module.exports = mongoose.model('DriverVehicle', driverVehicleSchema);
