# TrackNow Phase 11.2 – Prometheus & Grafana Monitoring Report

**Branch:** `perf/backend-optimization`  
**Date:** 2026-12-07

---

## 1. Architecture Overview

Integrated a self-hosted, internal-only observability stack into `docker-compose.yml` on the private `tracknow_internal` bridge network:

```text
Internet ──► Nginx (:80/:443) ──(/api/*)──► Backend (:5000, internal)
                                                ▲
                                  /metrics/prometheus (15s scrape)
                                                │
SSH Tunnel (127.0.0.1:3000) ──► Grafana ──► Prometheus (:9090, internal)
                                                ├──► Node Exporter (:9100, internal)
                                                └──► cAdvisor (:8080, internal)
```

---

## 2. Service Configuration & Resource Allocation (4 GB RAM EC2 Budget)

| Service | Image / Source | Network Exposure | Memory Limit | CPU Limit | Volume / Retention |
| :--- | :--- | :--- | ---: | ---: | :--- |
| `backend` | `./backend/Dockerfile` | Internal `:5000` only | `1536 MB` | `1.50` | `backend_backups:/app/backups` |
| `nginx` | `./nginx/Dockerfile` | Public `:80` / `:443` | `256 MB` | `0.50` | Static SPAs + `/api/` proxy |
| `prometheus` | `prom/prometheus:v2.53.1` | Internal `:9090` only | `512 MB` | `0.35` | `prometheus_data` (`7d`, `1GB` cap) |
| `grafana` | `grafana/grafana:11.1.0` | `127.0.0.1:3000` (SSH tunnel) | `256 MB` | `0.25` | `grafana_data` |
| `cadvisor` | `gcr.io/cadvisor/cadvisor:v0.49.1` | Internal `:8080` only | `128 MB` | `0.15` | Host cgroup/Docker RO mounts |
| `node-exporter` | `prom/node-exporter:v1.8.2` | Internal `:9100` only | `64 MB` | `0.10` | Host `/proc`, `/sys`, `/` RO mounts |
| **Total Container Ceilings** | — | — | **`2752 MB` (`2.69 GB`)** | — | Leaves **~1.25 GB** for Ubuntu 24.04 & Docker |

---

## 3. Metrics Collected & Dashboards

* **Backend (`/metrics/prometheus` via `prom-client`):**
  * **HTTP:** `tracknow_http_requests_total`, `tracknow_http_request_duration_seconds`, `tracknow_http_active_requests` (labels: `method`, normalized `route`, `status_code` — zero user IDs, tokens, or PII).
  * **Node.js:** `tracknow_nodejs_*` default metrics (CPU, heap, RSS, event-loop lag, uptime).
  * **MongoDB (Application-Side Driver Metrics):** `tracknow_mongodb_queries_total`, `tracknow_mongodb_query_duration_seconds`, `tracknow_mongodb_slow_queries_total`, `tracknow_mongodb_failed_queries_total` (labels: `command`, `collection`).
  * Existing `/api/metrics` JSON endpoint remains preserved and untouched.
* **Provisioned Grafana Dashboards (`monitoring/grafana/dashboards/`):**
  1. `ec2-server-overview.json`: EC2 CPU, RAM, disk, network, system load.
  2. `docker-container-monitoring.json`: Container CPU, memory, network, target `up` status.
  3. `tracknow-backend-monitoring.json`: RPS, Avg/P95/P99 latency, 4xx/5xx, active requests, event-loop lag, heap/RSS.
  4. `mongodb-monitoring.json`: Application-side query rate, avg latency, slow queries, failed queries, queries per HTTP request. *(Does not directly measure MongoDB Atlas server CPU or storage.)*

---

## 4. Security Configuration

* Prometheus (`9090`), Node Exporter (`9100`), cAdvisor (`8080`), and Backend (`5000`) are **not published** to host ports (`expose` only on `tracknow_internal`).
* `/metrics/prometheus` is outside `/api/`, so Nginx never proxies it to the public internet.
* Grafana is bound strictly to `127.0.0.1:3000` (SSH tunnel access: `ssh -L 3000:127.0.0.1:3000 ubuntu@<EC2_IP>`), with anonymous access and sign-up disabled and admin password required via `GRAFANA_ADMIN_PASSWORD`.

---

## 5. Validation Results

* **Local Backend Tests** (`verifySecurity.js` + `verifyPerfOptimizations.js`): **14/14 passed** (including `promRegister` `/metrics/prometheus` verification).
* **Frontend & Authenticator Builds:** All 5 builds (`client`, `admin`, `driver`, `master-admin`, `master-authenticator-app`) passed.
* **Docker Stack Validation:** **NOT EXECUTED locally** (Docker Compose v2 is unavailable in this sandboxed Windows CLI). Must be validated on the Ubuntu 24.04 EC2 host:
  ```bash
  docker compose --env-file .env.production config
  docker compose --env-file .env.production up -d --build
  docker compose ps
  # Verify Prometheus targets & Grafana datasource via SSH tunnel:
  curl -s http://127.0.0.1:3000/api/health
  ```

---

## 6. Remaining Limitations

1. MongoDB Atlas server-level metrics (Atlas CPU, IOPS, disk) are not directly scraped; only application-side driver metrics are collected unless Atlas Prometheus integration is added later.
2. Live container memory/CPU behavior under EC2 load must be verified with `docker stats` after deploying to the `t2.medium` instance.

