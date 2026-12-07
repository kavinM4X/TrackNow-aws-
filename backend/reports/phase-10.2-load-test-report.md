# TrackNow Phase 10.2 – Backend Load Test Report

**Branch:** `perf/backend-optimization`  
**Date:** 2026-12-07  
**Mode:** Read-only `GET` endpoints only (zero database mutations)

---

## 1. Test Environment & Hardware Specifications

| Component | Measured Details |
| :--- | :--- |
| **Host OS / Arch** | Windows (`win32` `10.0.26300`, `x64`) |
| **Node.js Runtime** | `v22.23.5` |
| **CPU** | AMD Ryzen 7 6800H with Radeon Graphics (`16` logical cores) |
| **Memory** | `15.26 GB` RAM |
| **Backend Target** | Local Express server (`http://127.0.0.1:5055`, `NODE_ENV=production`) |
| **MongoDB Environment** | External MongoDB Atlas cluster (reached over public internet from local host; `maxPoolSize: 50`, `minPoolSize: 5`) |
| **Load Runner** | `backend/load-tests/run-load-test.js` (`k6` and `autocannon` were not installed on host) |
| **Docker** | Not used for this local run (container resource metrics: `NOT MEASURED`) |
| **CPU Utilization (%)** | `NOT MEASURED` (Node event-loop lag and process memory were measured via `/api/metrics`) |

> **Scope Note:** Each concurrency stage (`1, 5, 10, 25, 50` virtual users) ran for **10 seconds** with a **2-second** cooldown and `50 ms` think time (~60s total). A sustained 5–10 minute soak test per stage was **NOT MEASURED** in this interactive run; capacity claims for sustained production traffic require running `STAGE_DURATION_SEC=300` on the target AWS EC2 instance.

---

## 2. Concurrency Stage Results (Measured)

| VUs | Duration (s) | Total Reqs | RPS | Avg (ms) | P50 (ms) | P95 (ms) | P99 (ms) | 2xx | 4xx | 5xx | Timeouts | DB Queries | Slow Queries (>100ms) | Failed Queries | Avg DB Query (ms) | Heap Used (MB) | RSS (MB) | Event Loop Lag P95 (ms) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **1** | 10.0 | 39 | 3.90 | 198.97 | 156.43 | 727.42 | 745.97 | 39 | 0 | 0 | 0 | 96 | 5 | 0 | 84.01 | 25.22 | 77.77 | 18.92 |
| **5** | 10.0 | 139 | 13.56 | 276.82 | 134.10 | 1024.96 | 1597.97 | 139 | 0 | 0 | 0 | 307 | 53 | 0 | 125.48 | 30.93 | 93.82 | 18.94 |
| **10** | 10.0 | 168 | 15.07 | 519.14 | 184.05 | 1577.04 | 3193.21 | 168 | 0 | 0 | 0 | 365 | 117 | 0 | 165.82 | 29.84 | 103.84 | 19.02 |
| **25** | 10.0 | 249 | 21.26 | 894.55 | 834.90 | 2481.88 | 3829.79 | 249 | 0 | 0 | 0 | 545 | 213 | 0 | 237.88 | 31.13 | 115.05 | 19.38 |
| **50** | 10.0 | 347 | 26.90 | 1375.65 | 1150.70 | 3118.93 | 4518.82 | 347 | 0 | 0 | 0 | 731 | 443 | 0 | 309.77 | 30.63 | 120.36 | 19.86 |

* **Total Requests Across All Stages:** `942`
* **Error Rate (4xx / 5xx / Timeouts / Failed DB Queries):** `0.00%` across all 5 stages.

---

## 3. Endpoint Breakdown at 50 Virtual Users (Measured)

| Endpoint | Count | Errors | Avg (ms) | P50 (ms) | P95 (ms) | P99 (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `GET /api/admin/users?page=1&limit=25` | 14 | 0 | 2653.94 | 2692.33 | 7662.08 | 7662.08 |
| `GET /api/admin/driver/entries?page=1&limit=25` | 12 | 0 | 2312.22 | 1796.91 | 4348.33 | 4348.33 |
| `GET /api/admin/driver/vehicles?page=1&limit=25` | 9 | 0 | 2167.64 | 1911.49 | 4518.82 | 4518.82 |
| `GET /api/auth/me` | 31 | 0 | 1834.71 | 1549.40 | 3107.24 | 7708.89 |
| `GET /api/admin/logs?page=1&limit=25` | 14 | 0 | 1801.89 | 1807.23 | 3086.04 | 3086.04 |
| `GET /api/admin/vehicle-rentals?page=1&limit=25` | 12 | 0 | 1763.82 | 1819.32 | 3105.43 | 3105.43 |
| `GET /api/admin/bookings?page=1&limit=25` | 27 | 0 | 1730.36 | 1626.83 | 3576.80 | 3684.52 |
| `GET /api/admin/dashboard-summary` | 31 | 0 | 1721.84 | 1592.92 | 3100.52 | 3690.76 |
| `GET /api/admin/batches/history?page=1&limit=25` | 17 | 0 | 1683.30 | 1517.15 | 3690.18 | 3690.18 |
| `GET /api/bookings/my?page=1&limit=25` | 32 | 0 | 1581.46 | 1432.50 | 4243.61 | 4959.73 |
| `GET /api/batches/my?page=1&limit=25` | 35 | 0 | 1230.90 | 997.31 | 2560.81 | 3092.43 |
| `GET /api/market-rates` | 57 | 0 | 922.18 | 867.91 | 2487.75 | 3122.28 |
| `GET /api/health/live` | 34 | 0 | 275.72 | 5.90 | 1182.23 | 1756.54 |
| `GET /api/health/ready` | 22 | 0 | 242.42 | 9.62 | 795.25 | 1154.63 |

---

## 4. Before-and-After Comparison

* **Previous Baseline:** No prior multi-endpoint load-test baseline existed (`backend/scripts/loadTest.js` only hit `/api/health/*` and `/api/market-rates` without authentication). Direct before-and-after RPS/p95 comparison is therefore **NOT MEASURED**.
* **Index & Query Round-Trip Improvements Verified:** Phase 10.1 eliminated all observed `COLLSCAN`s and in-memory `SORT` stages across the 17 audited queries, and Stage 1–3 reduced `GET /api/admin/bookings` to `3` queries (`protect` + `find` + 1 `$group` agg) and `GET /api/admin/logs` / `bookings/my` / `batches/history` to `2–3` queries per request.

---

## 5. Bottlenecks & Analysis

1. **Public Internet RTT to MongoDB Atlas (Primary Latency Driver):**
   * `GET /api/health/live` (0 DB queries) maintained `p50 = 5.90 ms` even at 50 VUs, and Node.js event-loop lag `p95` barely moved (`18.92 ms` → `19.86 ms`).
   * Meanwhile, single-query DB execution averaged `84.01 ms` at 1 VU and grew to `309.77 ms` at 50 VUs due to public-internet network RTT and Atlas shared-cluster concurrency.
2. **Per-Request `User.findById` in `protect` Auth Middleware:**
   * Every authenticated request executes `User.findById(decoded.id)` against Atlas before the route handler runs (accounting for `1` of the `2–3` queries on every protected endpoint).
3. **Application-Side CPU Work on `GET /api/admin/users`:**
   * `GET /api/admin/users` was the slowest endpoint (`avgMs = 735.9 ms` at 1 VU, `avgAppMs = 526.4 ms`; `p95 = 7662.08 ms` at 50 VUs) due to `decryptText(u.plainPassword)` processing on each returned user record.
4. **Memory & Stability:**
   * Heap (`25.22 → 30.63 MB`) and RSS (`77.77 → 120.36 MB`) remained bounded with zero errors or timeouts up to 50 VUs.

---

## 6. Recommendations

1. **Co-locate EC2 & MongoDB Atlas Region (Expected High Impact):** Deploy the EC2 instance in the exact same AWS region as the MongoDB Atlas cluster (e.g., `ap-south-1`) to reduce per-query network RTT from ~85 ms to ~1–3 ms.
2. **Short-TTL Auth User Cache (`5–15s`):** Cache `protect` middleware's `User.findById` lookup in-memory with a short TTL (invalidated on password/role/active-status change) to cut DB queries by 33–50% on protected endpoints.
3. **Avoid Decrypting `plainPassword` in `GET /api/admin/users` List:** Only decrypt/return `plainPassword` on an explicit single-user admin action rather than every paginated list load.
4. **Run Full 5–10 Minute EC2 Soak Test:** On the target EC2 staging environment, execute `STAGE_DURATION_SEC=300` with `run-load-test.js` or `k6-script.js` and capture `docker stats` CPU/memory metrics.
