const express = require('express');
const router = express.Router();
const { protect, masterAdminOnly } = require('../middleware/auth');
const {
  register,
  login,
  getMe,
  updateProfile,
  changePassword,
  masterAdminLogin,
  getAuthenticatorInfo
} = require('../controllers/authController');
const {
  issueEnrollmentChallenge,
  completeEnrollment,
  listEnrolledDevices,
  webauthnRegisterOptions,
  webauthnRegisterVerify,
  webauthnAuthOptions,
  webauthnAuthVerify
} = require('../controllers/masterAuthController');

// Public routes
router.post('/register', register);
router.post('/login', login);
router.post('/master-admin/login', masterAdminLogin);
router.get('/master-admin/authenticator-info', protect, masterAdminOnly, getAuthenticatorInfo);

// Master Admin device enrollment & WebAuthn passkeys
router.post('/master-admin/enroll/challenge', protect, masterAdminOnly, issueEnrollmentChallenge);
router.post('/master-admin/enroll/complete', protect, masterAdminOnly, completeEnrollment);
router.get('/master-admin/devices', protect, masterAdminOnly, listEnrolledDevices);

router.post('/master-admin/webauthn/register/options', protect, masterAdminOnly, webauthnRegisterOptions);
router.post('/master-admin/webauthn/register/verify', protect, masterAdminOnly, webauthnRegisterVerify);
router.post('/master-admin/webauthn/auth/options', webauthnAuthOptions);
router.post('/master-admin/webauthn/auth/verify', webauthnAuthVerify);

// Protected routes
router.get('/me', protect, getMe);
router.put('/profile', protect, updateProfile);
router.put('/change-password', protect, changePassword);

module.exports = router;
