const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

function getAuthenticatorEncryptionKey() {
  const raw = process.env.AUTHENTICATOR_ENCRYPTION_KEY || '';
  if (!raw) {
    throw new Error('AUTHENTICATOR_ENCRYPTION_KEY is not configured');
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  return crypto.scryptSync(raw, 'tracknow-authenticator-secret-v1', 32);
}

function encryptAuthenticatorSecret(plaintext) {
  if (!plaintext || typeof plaintext !== 'string') {
    throw new Error('Authenticator secret must be a non-empty string');
  }
  const key = getAuthenticatorEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:${iv.toString('hex')}:${encrypted.toString('hex')}:${tag.toString('hex')}`;
}

function decryptAuthenticatorSecret(cipherText) {
  if (!cipherText || typeof cipherText !== 'string' || !cipherText.startsWith('enc:')) {
    throw new Error('Invalid encrypted authenticator secret format');
  }
  const parts = cipherText.split(':');
  if (parts.length !== 4) {
    throw new Error('Malformed encrypted authenticator secret');
  }
  const [, ivHex, encryptedHex, tagHex] = parts;
  const key = getAuthenticatorEncryptionKey();
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedHex, 'hex')),
    decipher.final()
  ]);
  return decrypted.toString('utf8');
}

module.exports = {
  getAuthenticatorEncryptionKey,
  encryptAuthenticatorSecret,
  decryptAuthenticatorSecret
};
