const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },
  email: {
    type: String,
    required: false,
    unique: false,
    lowercase: true,
    trim: true
  },
  phone: {
    type: String,
    required: true,
    unique: true,
    trim: true
  },
  password: {
    type: String,
    required: true,
    minlength: 6,
    select: false
  },
  plainPassword: {
    type: String,
    select: false
  },
  role: {
    type: String,
    enum: ['user', 'admin', 'driver', 'staff', 'master_admin'],
    default: 'user'
  },
  address: {
    type: String,
    trim: true
  },
  farmDetails: {
    farmName: String,
    farmLocation: String,
    farmSize: String,
    licenseNumber: String
  },
  isActive: {
    type: Boolean,
    default: true
  },
  trackerEnabled: {
    type: Boolean,
    default: false
  },
  vehicleId: {
    type: String
  },
  profilePicture: {
    type: String
  },
  lastLogin: {
    type: Date
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

userSchema.index({ role: 1, isActive: 1, name: 1 });
userSchema.index({ role: 1, createdAt: -1 });
userSchema.index({ createdAt: -1 });

// Hash password before saving (never store reversible plaintext passwords)
userSchema.pre('save', async function(next) {
  if (this.isModified('password')) {
    this.password = await bcrypt.hash(this.password, 10);
  }
  if (this.isModified('plainPassword')) {
    this.plainPassword = undefined;
  }
  next();
});

// Method to compare password
userSchema.methods.comparePassword = async function(candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

module.exports = mongoose.model('User', userSchema);
