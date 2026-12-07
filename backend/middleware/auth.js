const jwt = require('jsonwebtoken');
const User = require('../models/User');
const cache = require('../utils/cache');

const AUTH_CACHE_TTL_MS = 10_000;

exports.invalidateAuthCache = (userId) => {
  if (userId) cache.delete(`auth:user:${String(userId)}`);
};

// Protect routes - verify JWT token
exports.protect = async (req, res, next) => {
  try {
    let token;

    // Check for token in Authorization header
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    }

    // Check if token exists
    if (!token) {
      return res.status(401).json({ 
        success: false, 
        message: 'Not authorized to access this route' 
      });
    }

    try {
      // Verify token with pinned algorithm
      const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });

      const cacheKey = `auth:user:${String(decoded.id)}`;
      let user = cache.get(cacheKey);
      if (!user) {
        user = await User.findById(decoded.id).select('-password -plainPassword').lean();
        if (user) {
          user.id = String(user._id);
          cache.set(cacheKey, user, AUTH_CACHE_TTL_MS);
        }
      }
      req.user = user;

      if (!req.user) {
        return res.status(401).json({ 
          success: false, 
          message: 'User not found' 
        });
      }

      if (!req.user.isActive) {
        return res.status(401).json({ 
          success: false, 
          message: 'User account is disabled' 
        });
      }

      next();
    } catch (error) {
      return res.status(401).json({ 
        success: false, 
        message: 'Token is invalid' 
      });
    }
  } catch (error) {
    return res.status(500).json({ 
      success: false, 
      message: 'Server error in authentication' 
    });
  }
};

// Admin only middleware
exports.adminOnly = (req, res, next) => {
  if (req.user && ['admin', 'master_admin'].includes(req.user.role)) {
    next();
  } else {
    return res.status(403).json({ 
      success: false, 
      message: 'Access denied. Admin only.' 
    });
  }
};

// Master Admin only middleware (supports master_admin role and designated root master admin account)
exports.masterAdminOnly = (req, res, next) => {
  const isMaster =
    req.user &&
    (req.user.role === 'master_admin' ||
      (req.user.role === 'admin' && String(req.user.email || '').toLowerCase() === 'masteradmin@tracknow.com'));
  if (isMaster) {
    next();
  } else {
    return res.status(403).json({
      success: false,
      message: 'Access denied. Master Admin only.'
    });
  }
};

// User only middleware
exports.userOnly = (req, res, next) => {
  if (req.user && req.user.role === 'user') {
    next();
  } else {
    return res.status(403).json({ 
      success: false, 
      message: 'Access denied. User only.' 
    });
  }
};

// Generate JWT Token
exports.generateToken = (id, expiresIn = '30d') => {
  return jwt.sign({ id }, process.env.JWT_SECRET, {
    expiresIn
  });
};
