const crypto = require('crypto');
const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse
} = require('@simplewebauthn/server');
const User = require('../models/User');
const Log = require('../models/Log');
const MasterAuthenticatorDevice = require('../models/MasterAuthenticatorDevice');
const MasterAuthChallenge = require('../models/MasterAuthChallenge');
const MasterWebAuthnCredential = require('../models/MasterWebAuthnCredential');
const { generateToken } = require('../middleware/auth');
const { encryptAuthenticatorSecret } = require('../utils/authenticatorCrypto');

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

function getWebAuthnConfig() {
  const rpID = (process.env.WEBAUTHN_RP_ID || '').trim();
  const rpName = (process.env.WEBAUTHN_RP_NAME || 'TrackNow Master Admin').trim();
  const origins = (process.env.WEBAUTHN_ORIGIN || '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);

  if (!rpID || !origins.length) {
    throw new Error('WEBAUTHN_RP_ID and WEBAUTHN_ORIGIN must be configured');
  }

  if (process.env.NODE_ENV === 'production') {
    for (const origin of origins) {
      if (!origin.startsWith('https://')) {
        throw new Error('WEBAUTHN_ORIGIN must use https:// in production');
      }
    }
  }

  return { rpID, rpName, origins };
}

// POST /api/auth/master-admin/enroll/challenge (Master Admin only)
exports.issueEnrollmentChallenge = async (req, res) => {
  try {
    const challenge = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);

    await MasterAuthChallenge.create({
      userId: req.user._id,
      type: 'enrollment',
      challenge,
      expiresAt
    });

    res.status(200).json({
      success: true,
      challenge,
      expiresAt: expiresAt.toISOString()
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to issue enrollment challenge' });
  }
};

// POST /api/auth/master-admin/enroll/complete (Master Admin only)
exports.completeEnrollment = async (req, res) => {
  try {
    const { challenge, deviceName } = req.body || {};
    if (!challenge || typeof challenge !== 'string') {
      return res.status(400).json({ success: false, message: 'Enrollment challenge is required' });
    }

    const consumed = await MasterAuthChallenge.findOneAndUpdate(
      {
        userId: req.user._id,
        type: 'enrollment',
        challenge: challenge.trim(),
        used: false,
        expiresAt: { $gt: new Date() }
      },
      { $set: { used: true } },
      { new: true }
    );

    if (!consumed) {
      return res.status(401).json({ success: false, message: 'Invalid or expired enrollment challenge' });
    }

    // Generate a brand-new cryptographically random 32-byte secret (never reuse bundled secrets)
    const rawSecret = crypto.randomBytes(32).toString('hex');
    const encryptedSecret = encryptAuthenticatorSecret(rawSecret);
    const deviceId = `dev_${crypto.randomBytes(12).toString('hex')}`;

    const device = await MasterAuthenticatorDevice.create({
      userId: req.user._id,
      deviceId,
      deviceName: String(deviceName || 'Android Authenticator').trim().slice(0, 64),
      encryptedSecret,
      isActive: true,
      enrolledAt: new Date()
    });

    await Log.create({
      userId: req.user._id,
      userName: req.user.name,
      userRole: req.user.role,
      action: `Enrolled Master Authenticator device (${device.deviceId})`,
      type: 'admin',
      page: 'master-authenticator'
    });

    // Returned ONLY once during initial provisioning
    res.status(201).json({
      success: true,
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      secret: rawSecret,
      enrolledAt: device.enrolledAt
    });
  } catch (error) {
    console.error('Device enrollment error:', error.message);
    res.status(500).json({ success: false, message: 'Device enrollment failed' });
  }
};

// GET /api/auth/master-admin/devices (Master Admin only — never exposes encryptedSecret)
exports.listEnrolledDevices = async (req, res) => {
  try {
    const devices = await MasterAuthenticatorDevice.find({ userId: req.user._id })
      .select('deviceId deviceName isActive enrolledAt lastUsedAt')
      .sort({ enrolledAt: -1 })
      .lean();
    res.status(200).json({ success: true, devices });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to list enrolled devices' });
  }
};

// POST /api/auth/master-admin/webauthn/register/options (Master Admin only)
exports.webauthnRegisterOptions = async (req, res) => {
  try {
    const { rpID, rpName } = getWebAuthnConfig();
    const existingCreds = await MasterWebAuthnCredential.find({ userId: req.user._id })
      .select('credentialID transports')
      .lean();

    const options = await generateRegistrationOptions({
      rpName,
      rpID,
      userName: req.user.email || 'masteradmin@tracknow.com',
      userID: new Uint8Array(Buffer.from(String(req.user._id))),
      attestationType: 'none',
      excludeCredentials: existingCreds.map((c) => ({
        id: c.credentialID,
        transports: c.transports
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'required'
      }
    });

    await MasterAuthChallenge.create({
      userId: req.user._id,
      type: 'webauthn_register',
      challenge: options.challenge,
      expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS)
    });

    res.status(200).json({ success: true, options });
  } catch (error) {
    console.error('WebAuthn register options error:', error.message);
    res.status(500).json({ success: false, message: error.message || 'WebAuthn configuration error' });
  }
};

function decodeAndValidateClientData(response, expectedCeremonyType) {
  const encoded = response?.response?.clientDataJSON;
  if (!encoded || typeof encoded !== 'string') {
    const err = new Error('Missing clientDataJSON');
    err.statusCode = 400;
    throw err;
  }

  let clientData;
  try {
    const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
    clientData = JSON.parse(decoded);
  } catch {
    const err = new Error('Malformed clientDataJSON');
    err.statusCode = 400;
    throw err;
  }

  if (!clientData || clientData.type !== expectedCeremonyType) {
    const err = new Error('Unexpected WebAuthn ceremony type');
    err.statusCode = 401;
    throw err;
  }

  if (typeof clientData.challenge !== 'string' || !clientData.challenge.trim()) {
    const err = new Error('Missing WebAuthn challenge in clientDataJSON');
    err.statusCode = 401;
    throw err;
  }

  return { challenge: clientData.challenge, clientData };
}

async function consumeWebAuthnChallenge({ userId, type, challenge }) {
  return MasterAuthChallenge.findOneAndUpdate(
    {
      userId,
      type,
      challenge,
      used: false,
      expiresAt: { $gt: new Date() }
    },
    { $set: { used: true } },
    { new: true }
  );
}

// POST /api/auth/master-admin/webauthn/register/verify (Master Admin only)
exports.webauthnRegisterVerify = async (req, res) => {
  try {
    const { rpID, origins } = getWebAuthnConfig();
    const { response, deviceName } = req.body || {};
    if (!response) {
      return res.status(400).json({ success: false, message: 'WebAuthn registration response is required' });
    }

    const { challenge } = decodeAndValidateClientData(response, 'webauthn.create');
    const challengeDoc = await consumeWebAuthnChallenge({
      userId: req.user._id,
      type: 'webauthn_register',
      challenge
    });

    if (!challengeDoc) {
      return res.status(401).json({ success: false, message: 'Invalid or expired registration challenge' });
    }

    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: challengeDoc.challenge,
      expectedOrigin: origins,
      expectedRPID: rpID,
      requireUserVerification: true
    });

    if (!verification.verified || !verification.registrationInfo) {
      return res.status(401).json({ success: false, message: 'WebAuthn registration verification failed' });
    }

    const { credential } = verification.registrationInfo;
    await MasterWebAuthnCredential.create({
      userId: req.user._id,
      credentialID: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: credential.transports || [],
      deviceName: String(deviceName || 'Web Passkey').trim().slice(0, 64)
    });

    res.status(201).json({
      success: true,
      verified: true,
      credentialID: credential.id
    });
  } catch (error) {
    console.error('WebAuthn register verify error:', error.message);
    if (error.statusCode === 400) {
      return res.status(400).json({ success: false, message: error.message });
    }
    res.status(401).json({ success: false, message: 'WebAuthn registration verification failed' });
  }
};

// POST /api/auth/master-admin/webauthn/auth/options (Public, rate-limited)
exports.webauthnAuthOptions = async (req, res) => {
  try {
    const { rpID } = getWebAuthnConfig();
    const masterUser = await User.findOne({ role: 'master_admin', isActive: true })
      .select('_id')
      .lean();
    if (!masterUser) {
      return res.status(401).json({ success: false, message: 'Master Admin passkey unavailable' });
    }

    const creds = await MasterWebAuthnCredential.find({ userId: masterUser._id })
      .select('credentialID transports')
      .lean();
    if (!creds.length) {
      return res.status(404).json({ success: false, message: 'No registered passkeys found' });
    }

    const options = await generateAuthenticationOptions({
      rpID,
      allowCredentials: creds.map((c) => ({
        id: c.credentialID,
        transports: c.transports
      })),
      userVerification: 'required'
    });

    await MasterAuthChallenge.create({
      userId: masterUser._id,
      type: 'webauthn_auth',
      challenge: options.challenge,
      expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS)
    });

    res.status(200).json({ success: true, options });
  } catch (error) {
    console.error('WebAuthn auth options error:', error.message);
    res.status(500).json({ success: false, message: error.message || 'WebAuthn configuration error' });
  }
};

// POST /api/auth/master-admin/webauthn/auth/verify (Public, rate-limited)
exports.webauthnAuthVerify = async (req, res) => {
  try {
    const { rpID, origins } = getWebAuthnConfig();
    const { response } = req.body || {};
    if (!response || !response.id) {
      return res.status(400).json({ success: false, message: 'WebAuthn assertion response is required' });
    }

    const { challenge } = decodeAndValidateClientData(response, 'webauthn.get');

    const masterUser = await User.findOne({ role: 'master_admin', isActive: true })
      .select('-password -plainPassword')
      .lean();
    if (!masterUser) {
      return res.status(401).json({ success: false, message: 'Invalid Master Admin credentials' });
    }

    const cred = await MasterWebAuthnCredential.findOne({
      userId: masterUser._id,
      credentialID: response.id
    });
    if (!cred) {
      return res.status(401).json({ success: false, message: 'Passkey credential not recognized' });
    }

    const challengeDoc = await consumeWebAuthnChallenge({
      userId: masterUser._id,
      type: 'webauthn_auth',
      challenge
    });
    if (!challengeDoc) {
      return res.status(401).json({ success: false, message: 'Invalid or expired authentication challenge' });
    }

    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challengeDoc.challenge,
      expectedOrigin: origins,
      expectedRPID: rpID,
      credential: {
        id: cred.credentialID,
        publicKey: Uint8Array.from(Buffer.from(cred.publicKey, 'base64url')),
        counter: cred.counter,
        transports: cred.transports
      },
      requireUserVerification: true
    });

    if (!verification.verified) {
      return res.status(401).json({ success: false, message: 'WebAuthn assertion verification failed' });
    }

    cred.counter = verification.authenticationInfo.newCounter;
    cred.lastUsedAt = new Date();
    await cred.save();

    const token = generateToken(masterUser._id, '10m');

    await Log.create({
      userId: masterUser._id,
      userName: masterUser.name,
      userRole: masterUser.role,
      action: 'Master Admin WebAuthn Passkey Login Success',
      type: 'login',
      page: 'master-admin-login'
    });

    res.status(200).json({
      success: true,
      message: 'Master Admin Login Successful',
      token,
      user: {
        id: masterUser._id,
        name: masterUser.name,
        email: masterUser.email,
        role: masterUser.role
      }
    });
  } catch (error) {
    console.error('WebAuthn auth verify error:', error.message);
    if (error.statusCode === 400) {
      return res.status(400).json({ success: false, message: error.message });
    }
    res.status(401).json({ success: false, message: 'WebAuthn assertion verification failed' });
  }
};

exports.decodeAndValidateClientData = decodeAndValidateClientData;
exports.consumeWebAuthnChallenge = consumeWebAuthnChallenge;
