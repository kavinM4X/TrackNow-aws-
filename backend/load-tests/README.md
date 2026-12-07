# TrackNow Backend Load Testing

Reusable, read-only load testing suite for the TrackNow Node.js + Express backend.

## Files

- `run-load-test.js`: Zero-dependency Node.js staged load runner (`1 → 5 → 10 → 25 → 50` virtual users) with automatic error-rate circuit breaker and `/api/metrics` correlation.
- `k6-script.js`: Equivalent k6 script for environments with `k6` installed.

## Safety Rules

1. Never run uncontrolled load against a live production database or public production service.
2. Only read-only `GET` endpoints are exercised.
3. Never commit or print `AUTH_TOKEN`, `BENCHMARK_KEY`, `METRICS_SECRET`, or `MONGODB_URI`.

## Running with Node.js (No External Tools Required)

Start the backend locally (preferably against a staging/test database), then run:

```bash
cd backend
BASE_URL=http://127.0.0.1:5000 \
STAGES=1,5,10,25,50 \
STAGE_DURATION_SEC=300 \
AUTH_TOKEN="<your_test_admin_jwt>" \
BENCHMARK_KEY="<your_benchmark_key>" \
node load-tests/run-load-test.js
```

For a quick smoke benchmark (15 seconds per stage):

```bash
STAGE_DURATION_SEC=15 node load-tests/run-load-test.js
```

## Running with k6

```bash
k6 run -e BASE_URL=http://127.0.0.1:5000 -e AUTH_TOKEN="<jwt>" backend/load-tests/k6-script.js
```
