const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');

const DEFAULT_DIR = path.join(__dirname, '..', 'backups');
const DEFAULT_RETENTION = 12;
const BACKUP_ALGO = 'aes-256-gcm';

function monthKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function backupRoot() {
  return process.env.BACKUP_DIR || DEFAULT_DIR;
}

function retentionMonths() {
  const n = Number(process.env.BACKUP_RETENTION_MONTHS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_RETENTION;
}

function isEnabled() {
  if (process.env.BACKUP_ENABLED === 'false') return false;
  return true;
}

function getBackupEncryptionKey(secretOverride) {
  const raw = secretOverride || process.env.BACKUP_ENCRYPTION_KEY || '';
  if (!raw) {
    throw new Error('BACKUP_ENCRYPTION_KEY must be set to encrypt/decrypt backups');
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  return crypto.scryptSync(raw, 'tracknow-backup-v1', 32);
}

function encryptBackupPayload(payload, secretOverride) {
  const key = getBackupEncryptionKey(secretOverride);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(BACKUP_ALGO, key, iv);
  const plaintext = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return JSON.stringify({
    v: 1,
    alg: BACKUP_ALGO,
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    data: encrypted.toString('base64')
  });
}

function decryptBackupPayload(rawContent, secretOverride) {
  const parsed = typeof rawContent === 'string' ? JSON.parse(rawContent) : rawContent;
  if (!parsed || parsed.alg !== BACKUP_ALGO || !parsed.iv || !parsed.tag || !parsed.data) {
    throw new Error('Invalid encrypted backup format');
  }
  const key = getBackupEncryptionKey(secretOverride);
  const decipher = crypto.createDecipheriv(BACKUP_ALGO, key, Buffer.from(parsed.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(parsed.tag, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(parsed.data, 'base64')),
    decipher.final()
  ]);
  return JSON.parse(decrypted.toString('utf8'));
}

function safeChmod(targetPath, mode) {
  try {
    fs.chmodSync(targetPath, mode);
  } catch {
    // Windows NTFS ignores POSIX mode bits; enforced on Linux/EC2
  }
}

async function exportDatabase() {
  if (!mongoose.connection?.db) {
    throw new Error('MongoDB is not connected');
  }

  const db = mongoose.connection.db;
  const collections = await db.listCollections().toArray();
  const payload = {
    database: db.databaseName,
    month: monthKey(),
    createdAt: new Date().toISOString(),
    collections: {}
  };

  for (const { name } of collections) {
    if (name.startsWith('system.')) continue;
    const projection = name === 'users' ? { plainPassword: 0 } : {};
    const docs = await db.collection(name).find({}, { projection }).toArray();
    payload.collections[name] = docs;
  }

  return payload;
}

function writeMonthlyBackup(payload, secretOverride) {
  const month = payload.month || monthKey();
  const root = backupRoot();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  safeChmod(root, 0o700);

  const dir = path.join(root, month);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  safeChmod(dir, 0o700);

  const encryptedEnvelope = encryptBackupPayload(payload, secretOverride);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(dir, `tracknow-backup-${stamp}.json.enc`);
  fs.writeFileSync(filePath, encryptedEnvelope, { encoding: 'utf8', mode: 0o600 });
  safeChmod(filePath, 0o600);

  const latestPath = path.join(dir, 'tracknow-backup-latest.json.enc');
  fs.writeFileSync(latestPath, encryptedEnvelope, { encoding: 'utf8', mode: 0o600 });
  safeChmod(latestPath, 0o600);

  return { month, dir, filePath, latestPath };
}

function restoreBackupFile(filePath, secretOverride) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return decryptBackupPayload(raw, secretOverride);
}

function pruneOldBackups() {
  const root = backupRoot();
  if (!fs.existsSync(root)) return { removed: [] };

  const keep = retentionMonths();
  const entries = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d{4}-\d{2}$/.test(e.name))
    .map((e) => e.name)
    .sort();

  const toRemove = entries.length > keep ? entries.slice(0, entries.length - keep) : [];
  const removed = [];

  for (const folder of toRemove) {
    const full = path.join(root, folder);
    fs.rmSync(full, { recursive: true, force: true });
    removed.push(folder);
  }

  return { removed };
}

function hasBackupForMonth(month = monthKey()) {
  const latestEnc = path.join(backupRoot(), month, 'tracknow-backup-latest.json.enc');
  const latestLegacy = path.join(backupRoot(), month, 'tracknow-backup-latest.json');
  return fs.existsSync(latestEnc) || fs.existsSync(latestLegacy);
}

async function runMonthlyBackup({ reason = 'scheduled' } = {}) {
  if (!isEnabled()) {
    return { skipped: true, reason: 'disabled' };
  }

  const month = monthKey();
  const payload = await exportDatabase();
  payload.reason = reason;

  writeMonthlyBackup(payload);
  const pruned = pruneOldBackups();

  return {
    ok: true,
    month,
    reason,
    encrypted: true,
    pruned: pruned.removed,
    collectionCount: Object.keys(payload.collections).length,
    documentCount: Object.values(payload.collections).reduce((n, arr) => n + arr.length, 0)
  };
}

function listBackups() {
  const root = backupRoot();
  if (!fs.existsSync(root)) return [];

  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d{4}-\d{2}$/.test(e.name))
    .map((e) => e.name)
    .sort()
    .reverse()
    .map((month) => {
      const latestEnc = path.join(root, month, 'tracknow-backup-latest.json.enc');
      if (fs.existsSync(latestEnc)) {
        const stat = fs.statSync(latestEnc);
        try {
          const data = restoreBackupFile(latestEnc);
          return {
            month,
            exists: true,
            encrypted: true,
            createdAt: data.createdAt,
            database: data.database,
            collectionCount: Object.keys(data.collections || {}).length,
            documentCount: Object.values(data.collections || {}).reduce((n, arr) => n + arr.length, 0),
            sizeBytes: stat.size
          };
        } catch {
          return { month, exists: true, encrypted: true, sizeBytes: stat.size };
        }
      }
      const latestLegacy = path.join(root, month, 'tracknow-backup-latest.json');
      if (fs.existsSync(latestLegacy)) {
        const stat = fs.statSync(latestLegacy);
        return { month, exists: true, encrypted: false, sizeBytes: stat.size };
      }
      return { month, exists: false };
    });
}

module.exports = {
  monthKey,
  backupRoot,
  hasBackupForMonth,
  runMonthlyBackup,
  listBackups,
  isEnabled,
  encryptBackupPayload,
  decryptBackupPayload,
  writeMonthlyBackup,
  restoreBackupFile
};
