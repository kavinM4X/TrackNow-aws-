const User = require('../models/User');
const { generateToken, invalidateAuthCache } = require('../middleware/auth');
const Log = require('../models/Log');
const { normalizePhone } = require('../utils/phone');

// Register new user
exports.register = async (req, res) => {
  try {
    const { name, email, password, phone, address, farmDetails, role } = req.body;
    const normalizedPhone = normalizePhone(phone);

    if (!name?.trim()) {
      return res.status(400).json({ success: false, message: 'Name is required' });
    }
    if (!normalizedPhone) {
      return res.status(400).json({ success: false, message: 'Valid phone number is required' });
    }
    if (!password || String(password).length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters' });
    }

    // Public self-registration is strictly limited to standard client ('user') accounts
    const safeRole = 'user';

    const userExists = await User.findOne({ phone: normalizedPhone });
    if (userExists) {
      return res.status(400).json({ 
        success: false, 
        message: 'User already exists with this phone number' 
      });
    }

    const user = await User.create({
      name: String(name).trim(),
      email,
      password,
      phone: normalizedPhone,
      address,
      farmDetails,
      role: safeRole
    });

    const isDriver = ['driver', 'staff'].includes(user.role);
    await Log.create({
      userId: user._id,
      userName: user.name,
      userRole: user.role,
      action: isDriver ? `driver registered (${user.role})` : `registered as ${user.role}`,
      type: 'login',
      page: isDriver ? 'driver-register' : 'register'
    });

    // Generate token
    const token = generateToken(user._id);

    res.status(201).json({
      success: true,
      message: 'User registered successfully',
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        farmDetails: user.farmDetails
      }
    });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error during registration',
      error: error.message 
    });
  }
};

// Login user
exports.login = async (req, res) => {
  try {
    const { phone, email, password } = req.body;

    const queryOr = [];
    if (email && typeof email === 'string' && email.trim()) {
      queryOr.push({ email: email.toLowerCase().trim() });
    }
    if (phone) {
      const normalizedPhone = normalizePhone(phone);
      if (normalizedPhone) {
        queryOr.push({ phone: normalizedPhone });
        const { phoneTail } = require('../utils/phone');
        const tail = phoneTail(phone);
        if (tail && tail.length >= 10) {
          queryOr.push({ phone: tail });
          queryOr.push({ phone: `+91${tail}` });
          queryOr.push({ phone: `91${tail}` });
        }
      }
    }

    if (queryOr.length === 0 || !password) {
      return res.status(400).json({ 
        success: false, 
        message: 'Please provide valid email or phone and password' 
      });
    }

    const user = await User.findOne({ $or: queryOr }).select('+password');
    
    if (!user) {
      return res.status(401).json({ 
        success: false, 
        message: 'Invalid credentials' 
      });
    }

    // Check if user is active
    if (!user.isActive) {
      return res.status(401).json({ 
        success: false, 
        message: 'Your account has been disabled. Please contact admin.' 
      });
    }

    // Check password
    const isPasswordMatch = await user.comparePassword(password);
    
    if (!isPasswordMatch) {
      const isDriver = ['driver', 'staff'].includes(user.role);
      await Log.create({
        userId: user._id,
        userName: user.name,
        userRole: user.role,
        action: isDriver ? 'driver login failed (wrong password)' : 'Invalid password attempt',
        type: 'login',
        page: isDriver ? 'driver-login' : 'login'
      });
      
      return res.status(401).json({ 
        success: false, 
        message: 'Invalid credentials' 
      });
    }

    // Update last login
    user.lastLogin = Date.now();
    await user.save();

    const isDriver = ['driver', 'staff'].includes(user.role);
    await Log.create({
      userId: user._id,
      userName: user.name,
      userRole: user.role,
      action: isDriver ? 'driver logged in' : 'logged in',
      type: 'login',
      page: isDriver ? 'driver-login' : 'login'
    });

    // Generate token
    const token = generateToken(user._id);

    res.status(200).json({
      success: true,
      message: 'Login successful',
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        address: user.address,
        farmDetails: user.farmDetails,
        profilePicture: user.profilePicture
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error during login',
      error: error.message 
    });
  }
};

// Get current user
exports.getMe = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password -plainPassword').lean();

    res.status(200).json({
      success: true,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        address: user.address,
        farmDetails: user.farmDetails,
        profilePicture: user.profilePicture,
        isActive: user.isActive,
        lastLogin: user.lastLogin,
        createdAt: user.createdAt
      }
    });
  } catch (error) {
    console.error('Get me error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error',
      error: error.message 
    });
  }
};

// Update user profile
exports.updateProfile = async (req, res) => {
  try {
    const { name, phone, email, address, farmDetails } = req.body;

    const user = await User.findById(req.user.id).select('-password -plainPassword');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (name && String(name).trim()) user.name = String(name).trim();
    if (phone) {
      const normalizedPhone = normalizePhone(phone);
      if (!normalizedPhone) {
        return res.status(400).json({ success: false, message: 'Invalid phone number' });
      }
      const phoneTaken = await User.findOne({ phone: normalizedPhone, _id: { $ne: user._id } }).select('_id').lean();
      if (phoneTaken) {
        return res.status(400).json({ success: false, message: 'Phone number already in use' });
      }
      user.phone = normalizedPhone;
    }
    if (email !== undefined && email !== '') {
      const normalized = String(email).toLowerCase().trim();
      const taken = await User.findOne({
        email: normalized,
        _id: { $ne: user._id }
      }).select('_id').lean();
      if (taken) {
        return res.status(400).json({
          success: false,
          message: 'Email already in use'
        });
      }
      user.email = normalized;
    }
    if (address !== undefined) user.address = String(address).trim();
    if (farmDetails && typeof farmDetails === 'object') {
      user.farmDetails = {
        farmName: farmDetails.farmName ?? user.farmDetails?.farmName,
        farmLocation: farmDetails.farmLocation ?? user.farmDetails?.farmLocation,
        farmSize: farmDetails.farmSize ?? user.farmDetails?.farmSize,
        licenseNumber: farmDetails.licenseNumber ?? user.farmDetails?.licenseNumber
      };
    }

    user.updatedAt = Date.now();
    await user.save();
    invalidateAuthCache(user._id);

    await Log.create({
      userId: user._id,
      userName: user.name,
      action: 'updated profile',
      type: 'login',
      page: 'profile'
    });

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        address: user.address,
        farmDetails: user.farmDetails,
        profilePicture: user.profilePicture
      }
    });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error during profile update',
      error: error.message 
    });
  }
};

// Change password
exports.changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ 
        success: false, 
        message: 'Please provide current and new password' 
      });
    }

    const user = await User.findById(req.user.id).select('+password');

    // Check current password
    const isPasswordMatch = await user.comparePassword(currentPassword);
    
    if (!isPasswordMatch) {
      return res.status(401).json({ 
        success: false, 
        message: 'Current password is incorrect' 
      });
    }

    // Update password (pre-save hook hashes with bcrypt)
    user.password = newPassword;
    user.updatedAt = Date.now();
    await user.save();
    invalidateAuthCache(user._id);

    await Log.create({
      userId: user._id,
      userName: user.name,
      action: 'changed password',
      type: 'login',
      page: 'profile'
    });

    res.status(200).json({
      success: true,
      message: 'Password changed successfully'
    });
  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error during password change',
      error: error.message 
    });
  }
};

// Master Admin Authenticator Login (userId + authCode only, role: 'master_admin', isActive: true)
exports.masterAdminLogin = async (req, res) => {
  try {
    const { userId, authCode } = req.body || {};
    const {
      getMasterSecret,
      getDailyUserId,
      verifyMasterAdminCredentialsAsync
    } = require('../utils/authenticator');
    const MasterAuthenticatorDevice = require('../models/MasterAuthenticatorDevice');
    const { decryptAuthenticatorSecret } = require('../utils/authenticatorCrypto');

    if (!userId || !authCode) {
      return res.status(400).json({
        success: false,
        message: 'Please provide valid Daily User ID and Authenticator Code'
      });
    }

    const masterUser = await User.findOne({
      role: 'master_admin',
      isActive: true
    })
      .select('-password -plainPassword')
      .lean();

    if (!masterUser) {
      await Log.create({
        userName: String(userId).slice(0, 64),
        action: 'Master Admin login failed',
        type: 'login',
        page: 'master-admin-login'
      });
      return res.status(401).json({
        success: false,
        message: 'Invalid Master Admin credentials'
      });
    }

    const enrolledDevices = await MasterAuthenticatorDevice.find({
      userId: masterUser._id,
      isActive: true
    })
      .select('+encryptedSecret')
      .lean();

    const envSecret = getMasterSecret();
    if (!enrolledDevices.length && !envSecret) {
      return res.status(500).json({
        success: false,
        message: 'Server configuration error: Master Authenticator secret is not configured'
      });
    }

    let isValid = false;
    let matchedSecret = null;

    for (const dev of enrolledDevices) {
      const devSecret = decryptAuthenticatorSecret(dev.encryptedSecret);
      const ok = await verifyMasterAdminCredentialsAsync(userId, authCode, devSecret, {
        replayScope: dev.deviceId
      });
      if (ok) {
        isValid = true;
        matchedSecret = devSecret;
        await MasterAuthenticatorDevice.updateOne(
          { _id: dev._id },
          { $set: { lastUsedAt: new Date() } }
        );
        break;
      }
    }

    // Controlled migration fallback: verify against dedicated MASTER_AUTHENTICATOR_SECRET if configured
    if (!isValid && envSecret) {
      const ok = await verifyMasterAdminCredentialsAsync(userId, authCode, envSecret, {
        replayScope: 'env'
      });
      if (ok) {
        isValid = true;
        matchedSecret = envSecret;
      }
    }

    if (!isValid) {
      await Log.create({
        userName: String(userId).slice(0, 64),
        action: 'Master Admin login failed',
        type: 'login',
        page: 'master-admin-login'
      });

      return res.status(401).json({
        success: false,
        message: 'Invalid Master Admin credentials'
      });
    }

    const userIdToUse = masterUser._id;
    const token = generateToken(userIdToUse, '10m');

    await Log.create({
      userId: userIdToUse,
      userName: masterUser.name,
      userRole: masterUser.role,
      action: 'Master Admin Authenticator Login Success',
      type: 'login',
      page: 'master-admin-login'
    });

    res.status(200).json({
      success: true,
      message: 'Master Admin Login Successful',
      token,
      user: {
        id: userIdToUse,
        name: masterUser.name,
        email: masterUser.email,
        role: masterUser.role,
        dailyUserId: getDailyUserId(matchedSecret)
      }
    });
  } catch (error) {
    console.error('Master admin login error:', error.message);
    res.status(500).json({
      success: false,
      message: 'Server error during master admin login'
    });
  }
};

// Get Live Authenticator Info (Master Admin only; never expose secret)
exports.getAuthenticatorInfo = async (req, res) => {
  try {
    const {
      getDailyUserId,
      getAuthenticatorCode,
      getRemainingSeconds
    } = require('../utils/authenticator');

    const dailyUserId = getDailyUserId();
    const currentCode = getAuthenticatorCode();
    const remainingSeconds = getRemainingSeconds();

    res.status(200).json({
      success: true,
      dailyUserId,
      currentCode,
      remainingSeconds,
      account: 'MASTER ADMIN (TrackNow)'
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

