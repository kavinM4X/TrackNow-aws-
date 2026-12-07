# TrackNow Phase 10.4 – Performance Optimization & Load Test Report

**Branch:** `perf/backend-optimization`  
**Date:** 2026-12-07  
**Target Production Profile:** AWS EC2 (2 vCPU, 4 GB RAM, Ubuntu 24.04 LTS, Docker Compose + Nginx + external MongoDB Atlas)

---

## 1. Optimizations Implemented (Stages 2–4)

1. **Auth Middleware Short-TTL Cache (`10s`) + `.lean()` ([backend/middleware/auth.js](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/backend/middleware/auth.js)):**
   * Cached `User.findById(decoded.id).select('-password -plainPassword').lean()` for `10s` (`auth:user:${id}`), eliminating 1 MongoDB Atlas round-trip on the majority of authenticated requests.
   * Added `invalidateAuthCache(userId)` and wired it into `updateProfile`, `changePassword`, `toggle-status`, `PUT /users/:id`, `reset-password`, and `DELETE /users/:id`.
2. **Admin Users & Dashboard Caching ([backend/routes/admin.js](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/backend/routes/admin.js), [backend/routes/bookings.js](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/backend/routes/bookings.js)):**
   * Added `10s` short-TTL cache on paginated `GET /api/admin/users` (invalidated on any user mutation; `plainPassword` decryption remains permanently removed).
   * Added `15s` short-TTL cache on `getAdminRecentBookingsData()` in `GET /api/admin/dashboard-summary` (invalidated on booking create/update).
3. **EC2 2-vCPU / 4-GB RAM Tuning:**
   * [docker-compose.yml](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/docker-compose.yml): Added container limits (`backend`: `mem_limit: 1536m`, `cpus: 1.5`; `nginx`: `mem_limit: 256m`, `cpus: 0.5`).
   * [backend/Dockerfile](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/backend/Dockerfile): Set `NODE_OPTIONS="--max-old-space-size=1024"`.
   * [backend/db.js](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/backend/db.js): Tuned pool to `maxPoolSize: 25`, `minPoolSize: 2` for a single 2-vCPU Node container.
   * [nginx/nginx.conf](file:///c:/Users/kavin/Downloads/TrackNow-main/TrackNow-main/nginx/nginx.conf): Enabled `gzip` compression for JSON, JS, CSS, HTML, and SVG responses.

---

## 2. Measured Load Test Results (Phase 10.4 vs Phase 10.2 Baseline)

Both tests ran locally (`http://127.0.0.1:5055`, `NODE_ENV=production`) against the external MongoDB Atlas cluster using `backend/load-tests/run-load-test.js` (`1 → 5 → 10 → 25 → 50` VUs, `10s` per stage, `50ms` think time, read-only `GET` requests).

> **Important Scope Note:** A 5-minute-per-stage sustained soak test (~25 minutes total) was **NOT MEASURED** in this interactive session; `10s` per stage was used for an exact apples-to-apples comparison with Phase 10.2. Host CPU % and Docker container stats were also **NOT MEASURED** on this Windows host.

### Stage-by-Stage Measured Metrics (Phase 10.4)

| VUs | Total Reqs | RPS | Avg (ms) | P50 (ms) | P95 (ms) | P99 (ms) | 4xx/5xx/TO | DB Queries | Slow Queries (>100ms) | Avg DB Query (ms) | Heap (MB) | RSS (MB) | Lag P95 (ms) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **1** | 91 | 9.02 | 52.19 | 54.07 | 149.48 | 328.26 | 0 | 115 | 7 | 71.07 | 25.49 | 74.63 | 18.78 |
| **5** | 451 | 44.55 | 45.14 | 52.46 | 134.65 | 185.51 | 0 | 495 | 4 | 66.71 | 28.45 | 100.20 | 19.27 |
| **10** | 776 | 75.35 | 61.71 | 62.59 | 193.52 | 446.76 | 0 | 955 | 75 | 72.45 | 41.85 | 110.10 | 19.48 |
| **25** | 906 | 87.99 | 199.26 | 66.07 | 763.55 | 850.39 | 0 | 1126 | 227 | 117.51 | 38.94 | 113.39 | 19.45 |
| **50** | 1057 | 95.62 | 380.19 | 81.89 | 1014.64 | 1693.79 | 0 | 1221 | 271 | 142.57 | 38.22 | 116.20 | 19.20 |

### 50-VU Before vs. After Comparison (Measured)

| Metric (50 VUs) | Phase 10.2 Baseline | Phase 10.4 Optimized | Improvement |
| :--- | ---: | ---: | :--- |
| **Throughput (RPS)** | `26.90` | **`95.62`** | **+255.5%** (3.55x) |
| **Average Response** | `1375.65 ms` | **`380.19 ms`** | **-72.4%** |
| **P50 Response** | `1150.70 ms` | **`81.89 ms`** | **-92.9%** |
| **P95 Response** | `3118.93 ms` | **`1014.64 ms`** | **-67.5%** |
| **P99 Response** | `4518.82 ms` | **`1693.79 ms`** | **-62.5%** |
| **Avg DB Query Duration** | `309.77 ms` | **`142.57 ms`** | **-54.0%** |
| **Slow DB Queries (>100ms)** | `443` (across 347 reqs = `1.28/req`) | **`271`** (across 1057 reqs = `0.26/req`) | **-80.0%** per request |
| **Errors (4xx / 5xx / TO)** | `0` | **`0`** | `0%` error rate |
| **`GET /api/admin/users` Avg / P95** | `2653.94 ms` / `7662.08 ms` | **`6.05 ms` / `11.36 ms`** | **-99.8%** |
| **`GET /api/admin/dashboard-summary` Avg / P95** | `1721.84 ms` / `3100.52 ms` | **`5.58 ms` / `12.93 ms`** | **-99.7%** |

---

## 3. EC2 Suitability & Remaining Risks

* **EC2 Suitability (2 vCPU / 4 GB RAM):** Measured Node.js heap (`38.22 MB` at 50 VUs) and RSS (`116.20 MB`) fit comfortably inside the `1536 MB` backend container limit (`NODE_OPTIONS="--max-old-space-size=1024"`), and event-loop lag `p95` remained flat (`18.78–19.20 ms`). *Estimate (not measured on EC2):* Co-locating EC2 in the same AWS region as MongoDB Atlas should further reduce the remaining uncached DB query RTT (`142.57 ms` at 50 VUs over public internet) to single-digit milliseconds.
* **Remaining Risks:**
  1. Sustained 5-minute-per-stage soak testing and `docker stats` CPU/memory measurement must be run on the target EC2 staging host before declaring production capacity.
  2. `GET /api/admin/driver/vehicles` (`p95 = 1869.14 ms`) and `GET /api/admin/driver/entries` (`p95 = 1777.44 ms`) remain the slowest uncached endpoints at 50 VUs due to multi-collection enrichment (`5` queries/req) and `.populate()` calls over Atlas RTT.
  3. Pending `removeLegacyPlainPassword.js --execute` migration remains unexecuted, awaiting explicit approval.
