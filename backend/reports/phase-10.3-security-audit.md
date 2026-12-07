# TrackNow Phase 10.3 – Security Audit & Remediation Report

**Branch:** `perf/backend-optimization`  
**Date:** 2026-12-07  
**Scope:** Full-stack backend, authentication, authorization, backup, and client secret audit + remediation.

---

## 1. Confirmed Vulnerabilities & Remediation Status

| Severity | Finding | Location | Status |
| :--- | :--- | :--- | :--- |
| **Critical** | Unauthenticated `GET /api/auth/master-admin/authenticator-info` exposed `MASTER_SECRET` and live TOTP codes | `backend/routes/auth.js`, `backend/controllers/authController.js` | **FIXED** (protected by `protect, masterAdminOnly`; `secret` removed from response) |
| **Critical** | Master Admin login bypass (`inputUser !== 'masteradmin@tracknow.com'`), 5-char `authCode` acceptance, hardcoded demo codes, weak 32-bit hash | `backend/controllers/authController.js`, `backend/utils/authenticator.js` | **FIXED** (replaced with real HMAC-SHA256 + `timingSafeEqual`; all bypasses removed; requires valid TOTP or `bcrypt`-verified password) |
| **Critical** | Reversible `plainPassword` storage & `GET /api/admin/users` returning decrypted/hardcoded passwords | `backend/models/User.js`, `backend/routes/admin.js`, `backend/controllers/authController.js`, `backend/utils/createAppUser.js` | **FIXED in code** (`select: false` added; `plainPassword` writes removed; `GET /api/admin/users` never returns passwords or hardcoded fallbacks; DB `bcrypt` hashes preserved) |
| **Critical** | Unauthenticated `POST /api/admin/system/reboot` | `backend/routes/admin.js` | **FIXED** (requires `protect, masterAdminOnly`) |
| **High** | No `master_admin` vs `admin` role separation on destructive/backup/reset routes | `backend/middleware/auth.js`, `backend/models/User.js`, `backend/routes/admin.js` | **FIXED** (added `masterAdminOnly` middleware; applied to `/purge-data`, `DELETE /users/:id`, `POST /users/:id/reset-password`, `/backups*`, `/system/reboot`) |
| **High** | `GET /api/batches/:id` IDOR allowed `driver`/`staff` to read any client batch | `backend/routes/batches.js` | **FIXED** (restricted to `admin`/`master_admin` or owning `userId`) |
| **High** | Driver IDOR on `partyId` in `GET /api/driver/rates` and `POST /api/driver/entries`; unescaped `driverName` vehicle fallback | `backend/routes/driverManagement.js` | **FIXED** (`verifyDriverPartyAccess` enforces party ownership; `driverName` regex escaped and restricted to unassigned vehicles) |
| **High** | `plainPassword` attached to `req.user` in `protect`; `JWT_SECRET` not checked at production startup; `jwt.verify` algorithm unpinned | `backend/middleware/auth.js`, `backend/app.js` | **FIXED** (`-password -plainPassword` in `protect`; `algorithms: ['HS256']`; startup `JWT_SECRET` check in production) |
| **High** | Open CORS (`*`) in production when `CORS_ORIGIN` is unset | `backend/app.js` | **FIXED** (fail-closed `origin: false` in `NODE_ENV=production` when `CORS_ORIGIN` is empty) |
| **Medium** | Public `/api/auth/register` allowed self-assigning `driver`/`staff` roles | `backend/controllers/authController.js` | **FIXED** (forced `role: 'user'` on public registration) |
| **Medium** | `PUT /api/bookings/:id` allowed users to set arbitrary booking `status` | `backend/routes/bookings.js` | **FIXED** (restricted user status updates to `'cancelled'` only; enforces `date >= today`) |
| **Medium** | `updateProfile` runtime crash (`.lean()` + `.save()`) and raw `farmDetails` spread | `backend/controllers/authController.js` | **FIXED** (removed `.lean()`, normalized `phone`, whitelisted `farmDetails` fields) |
| **Medium** | `GET /api/admin/backups` leaked server filesystem path `backupDir` | `backend/routes/admin.js` | **FIXED** (removed `backupDir` from API response) |
| **Medium** | Raw `err.message` in global 500 error handler | `backend/app.js` | **FIXED** (returns generic `'Internal server error'` when `NODE_ENV=production`) |

*(Note: No file upload / `multer` / `cloudinary` endpoints exist in the repository.)*

---

## 2. Verification Results

* **Backend Regression & Unit Tests** (`node --test backend/scripts/verifySecurity.js backend/scripts/verifyPerfOptimizations.js`):
  * **9/9 passed (0 failed)** covering: HMAC TOTP validation & bypass rejection, `User` schema `select: false`, `protect`/`adminOnly`/`masterAdminOnly` RBAC, unauthenticated `/authenticator-info` & `/system/reboot` blocking, `/api/admin/users` password non-exposure, `GET /api/batches/:id` IDOR blocking, `driver` `partyId` IDOR blocking, `PUT /api/bookings/:id` status manipulation blocking, and Stage 1–5 performance tests.
* **Frontend Production Builds:**
  * `npm run build:client` — **passed** (4.96s)
  * `npm run build:admin` — **passed** (4.05s)
  * `npm run build:driver` — **passed** (1.96s)
  * `npm run build:master-admin` — **passed** (10.43s)

---

## 3. Remaining Risks & Migration Requirements

1. **Legacy `plainPassword` Data in MongoDB Atlas (Approval Required):** Existing `User` documents in MongoDB Atlas still contain legacy `plainPassword` fields (no longer read or returned by the API). When ready, run a one-time approved migration:
   ```js
   db.users.updateMany({}, { $unset: { plainPassword: "" } });
   ```
2. **Master Authenticator Secret & `master-authenticator-app`:** Ensure `MASTER_AUTHENTICATOR_SECRET` is set in production `backend/.env.production` and `master-authenticator-app/.env` (and note `master-authenticator-app/src/utils/cryptoTotp.js` still uses its client-side `simpleHmacSha256` fallback; for production, align the mobile authenticator app to HMAC-SHA256 or use standard TOTP apps).
3. **Plaintext JSON Backups:** [backend/utils/monthlyBackup.js](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/backend/utils/monthlyBackup.js) writes unencrypted JSON files to disk (`./backups`). Ensure EC2 volume encryption (EBS encryption) and strict directory permissions (`chmod 700`) are enabled, or encrypt backup archives before storage.
4. **Master Admin UI (`frontend-master-admin`):** [UserManagement.jsx](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/frontend-master-admin/src/pages/UserManagement.jsx) previously displayed `plainPassword` from `/api/admin/users`; since the API no longer returns plaintext passwords, the UI will no longer show other users' passwords.
