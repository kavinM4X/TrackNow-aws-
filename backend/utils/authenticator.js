const crypto = require('crypto');
const mongoose = require('mongoose');
const MasterTotpReplay = require('../models/MasterTotpReplay');

function getMasterSecret() {
  return process.env.MASTER_AUTHENTICATOR_SECRET || '';
}

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // 30 non-ambiguous uppercase characters

function hmacInt(secret, message) {
  if (!secret) throw new Error('MASTER_AUTHENTICATOR_SECRET is not configured');
  const hex = crypto.createHmac('sha256', secret).update(message).digest('hex');
  return parseInt(hex.slice(0, 12), 16);
}

/**
 * Computes a 6-Digit Daily User ID (e.g. 763412)
 * Changes every 24 hours at 00:00 UTC
 */
function getDailyUserId(secret = getMasterSecret(), date = new Date()) {
  const dateStr = date.toISOString().split('T')[0]; // YYYY-MM-DD
  const hashVal = hmacInt(secret, `USER_ID_${dateStr}`);
  const num = (hashVal % 900000) + 100000;
  return String(num);
}

/**
 * Computes the 60-second 5-character Alphanumeric TOTP Code
 */
function getAuthenticatorCode(secret = getMasterSecret(), timestampMs = Date.now()) {
  return getCryptoAuthenticatorCode(secret, timestampMs);
}

/**
 * Crypto HMAC-SHA256 TOTP code calculation
 */
function getCryptoAuthenticatorCode(secret = getMasterSecret(), timestampMs = Date.now()) {
  if (!secret) throw new Error('MASTER_AUTHENTICATOR_SECRET is not configured');
  const timeStepSeconds = 60;
  const counter = Math.floor(timestampMs / 1000 / timeStepSeconds);
  const hash = crypto.createHmac('sha256', secret).update(`TOTP_${counter}`).digest('hex');

  let code = '';
  for (let i = 0; i < 5; i++) {
    const sub = parseInt(hash.substring(i * 4, (i + 1) * 4), 16);
    code += ALPHABET[sub % ALPHABET.length];
  }
  return code;
}

/**
 * Calculates remaining seconds in the current 60-second window
 */
function getRemainingSeconds(timestampMs = Date.now()) {
  return 60 - Math.floor((timestampMs / 1000) % 60);
}

const usedTotpCodes = new Map();
const REPLAY_WINDOW_MS = 3 * 60 * 1000;

function pruneUsedCodes(now) {
  for (const [k, exp] of usedTotpCodes.entries()) {
    if (exp <= now) usedTotpCodes.delete(k);
  }
}

/**
 * Validates Master Admin Login Credentials
 * Checks current time window ± 1 minute drift with replay protection.
 */
function verifyMasterAdminCredentials(userId, authCode, secret = getMasterSecret(), { timestampMs = Date.now() } = {}) {
  if (!secret) {
    throw new Error('MASTER_AUTHENTICATOR_SECRET is not configured');
  }
  if (!userId || !authCode) return false;

  const normalizedUserId = String(userId).trim().toUpperCase();
  const normalizedAuthCode = String(authCode).trim().toUpperCase();
  const currentDailyId = getDailyUserId(secret, new Date(timestampMs)).toUpperCase();

  if (normalizedUserId !== currentDailyId) {
    return false;
  }

  pruneUsedCodes(timestampMs);
  const replayKey = `${currentDailyId}:${normalizedAuthCode}`;
  if (usedTotpCodes.has(replayKey)) {
    return false;
  }

  // Check 60-sec TOTP windows (current, -60s, +60s)
  const timeSteps = [timestampMs, timestampMs - 60000, timestampMs + 60000];

  for (const t of timeSteps) {
    const expectedCryptoCode = getCryptoAuthenticatorCode(secret, t).toUpperCase();
    if (
      normalizedAuthCode.length === expectedCryptoCode.length &&
      crypto.timingSafeEqual(Buffer.from(normalizedAuthCode), Buffer.from(expectedCryptoCode))
    ) {
      usedTotpCodes.set(replayKey, timestampMs + REPLAY_WINDOW_MS);
      return true;
    }
  }

  return false;
}

async function recordPersistentReplay(replayKey, timestampMs) {
  if (mongoose.connection.readyState !== 1) return true;
  try {
    await MasterTotpReplay.create({
      key: replayKey,
      expiresAt: new Date(timestampMs + REPLAY_WINDOW_MS)
    });
    return true;
  } catch (err) {
    if (err && err.code === 11000) return false;
    throw err;
  }
}

async function verifyMasterAdminCredentialsAsync(
  userId,
  authCode,
  secret = getMasterSecret(),
  { timestampMs = Date.now(), replayScope = 'global' } = {}
) {
  if (!secret) {
    throw new Error('MASTER_AUTHENTICATOR_SECRET is not configured');
  }
  if (!userId || !authCode) return false;

  const normalizedUserId = String(userId).trim().toUpperCase();
  const normalizedAuthCode = String(authCode).trim().toUpperCase();
  const currentDailyId = getDailyUserId(secret, new Date(timestampMs)).toUpperCase();

  if (normalizedUserId !== currentDailyId) {
    return false;
  }

  pruneUsedCodes(timestampMs);
  const replayKey = `${replayScope}:${currentDailyId}:${normalizedAuthCode}`;
  if (usedTotpCodes.has(replayKey)) {
    return false;
  }

  const timeSteps = [timestampMs, timestampMs - 60000, timestampMs + 60000];
  let matched = false;
  for (const t of timeSteps) {
    const expectedCryptoCode = getCryptoAuthenticatorCode(secret, t).toUpperCase();
    if (
      normalizedAuthCode.length === expectedCryptoCode.length &&
      crypto.timingSafeEqual(Buffer.from(normalizedAuthCode), Buffer.from(expectedCryptoCode))
    ) {
      matched = true;
      break;
    }
  }

  if (!matched) return false;

  const ok = await recordPersistentReplay(replayKey, timestampMs);
  if (!ok) return false;

  usedTotpCodes.set(replayKey, timestampMs + REPLAY_WINDOW_MS);
  return true;
}

function clearReplayCache() {
  usedTotpCodes.clear();
}

module.exports = {
  getMasterSecret,
  getDailyUserId,
  getAuthenticatorCode,
  getCryptoAuthenticatorCode,
  getRemainingSeconds,
  verifyMasterAdminCredentials,
  verifyMasterAdminCredentialsAsync,
  clearReplayCache
};
