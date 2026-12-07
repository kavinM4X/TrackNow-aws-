# TrackNow Phase 10.3.1 – Security Migration & Authenticator Hardening Report

**Branch:** `perf/backend-optimization`  
**Date:** 2026-12-07

---

## 1. Changes Implemented

### A. Master Authenticator Compatibility & Replay Protection
* [master-authenticator-app/src/utils/cryptoTotp.js](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/master-authenticator-app/src/utils/cryptoTotp.js):
  * Replaced the weak 32-bit `simpleHmacSha256` hash with a pure-JS RFC 2104 **HMAC-SHA256** implementation matching `backend/utils/authenticator.js` byte-for-byte (`USER_ID_${dateStr}` and `TOTP_${counter}`).
  * Removed the hardcoded fallback secret (`'TRACKNOW_MASTER_SECRET_KEY_2026'`). Reads only `VITE_MASTER_SECRET` / `EXPO_PUBLIC_MASTER_SECRET` and returns `'UNCONFIGURED'` / `'-----'` when unconfigured.
* [backend/utils/authenticator.js](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/backend/utils/authenticator.js):
  * Added bounded 3-minute replay protection (`usedTotpCodes` cache) so a TOTP code cannot be reused within the ±1 minute drift window.

### B. Legacy `plainPassword` Migration Script (Dry-Run Only)
* [backend/scripts/removeLegacyPlainPassword.js](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/backend/scripts/removeLegacyPlainPassword.js):
  * Defaults to `DRY_RUN` mode; requires `--execute` to run `$unset: { plainPassword: '' }`.
  * Enforces optional `EXPECTED_DB_NAME` safety check, never modifies `password` (bcrypt hashes), `_id`, `role`, or other fields, and never prints secrets or personal user data.
  * **Live Atlas Dry-Run Result (read-only):**
    * Database: `Tracknow`
    * `totalUsers`: `8`
    * `withPlainPasswordBefore`: `7`
    * `withBcryptPasswordBefore`: `8`
    * `modifiedCount`: `0` (awaiting explicit approval before running `--execute`).

### C. Backup Security (Encryption at Rest & Permissions)
* [backend/utils/monthlyBackup.js](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/backend/utils/monthlyBackup.js):
  * Enforces `0o700` permissions on backup directories and `0o600` on backup files.
  * Strips legacy `plainPassword` from `users` during `exportDatabase()` (retaining `bcrypt` `password` hashes for disaster recovery).
  * Encrypts all backup payloads at rest using **AES-256-GCM** (`BACKUP_ENCRYPTION_KEY` env var, never hardcoded) into `.json.enc` files (`tracknow-backup-*.json.enc` and `tracknow-backup-latest.json.enc`).
  * Added `restoreBackupFile()` / `decryptBackupPayload()` and verified round-trip decryption and wrong-key rejection.
  * Updated [backend/.env.example](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/backend/.env.example) to document `BACKUP_ENCRYPTION_KEY` and `MASTER_AUTHENTICATOR_SECRET`.

---

## 2. Verification Results

* **Backend Security & Performance Suite** (`node --test backend/scripts/verifySecurity.js backend/scripts/verifyPerfOptimizations.js`): **13/13 passed (0 failed)**:
  * Mobile `cryptoTotp.js` vs. backend `authenticator.js` HMAC-SHA256 compatibility
  * Invalid, expired, replayed, and missing-secret TOTP rejection
  * Absence of hardcoded client secret in `cryptoTotp.js`
  * `removeLegacyPlainPassword.js` dry-run & execution preserving `bcrypt` hashes
  * `monthlyBackup.js` AES-256-GCM encryption, restoration, wrong-key rejection, and missing-key rejection
  * `User` `bcrypt` `comparePassword` compatibility
  * All Phase 10.3 RBAC, IDOR, and Phase 9 performance tests
* **Production Builds:**
  * `npm run build:client` — **passed** (4.68s)
  * `npm run build:admin` — **passed** (3.85s)
  * `npm run build:driver` — **passed** (1.99s)
  * `npm run build:master-admin` — **passed** (9.82s)
  * `master-authenticator-app` `npm run build` — **passed** (0.99s)
* **Live Database Operations:** Only the read-only dry-run count (`totalUsers: 8`, `withPlainPasswordBefore: 7`) was executed on MongoDB Atlas. **Zero live records were modified.**

---

## 3. Remaining Risks & Approval Pending

1. **Legacy `plainPassword` Migration Awaiting Approval:** 7 of 8 `users` documents on Atlas (`Tracknow`) still contain the legacy `plainPassword` field. Run `cd backend && EXPECTED_DB_NAME=Tracknow node scripts/removeLegacyPlainPassword.js --execute` once approved.
2. **Production Secrets Required Before EC2 Start:** Ensure `BACKUP_ENCRYPTION_KEY` and `MASTER_AUTHENTICATOR_SECRET` are set in `backend/.env.production` (and `EXPO_PUBLIC_MASTER_SECRET` / `VITE_MASTER_SECRET` in `master-authenticator-app` builds).
3. **In-Memory Replay Cache Scope:** `usedTotpCodes` is in-memory per Node process (sufficient for the single-container EC2 architecture; move to Redis if horizontally scaled).
