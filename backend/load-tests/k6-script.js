import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:5000';
const AUTH_TOKEN = __ENV.AUTH_TOKEN || '';
const BENCHMARK_KEY = __ENV.BENCHMARK_KEY || '';

export const options = {
  stages: [
    { duration: '1m', target: 1 },
    { duration: '2m', target: 5 },
    { duration: '2m', target: 10 },
    { duration: '3m', target: 25 },
    { duration: '3m', target: 50 },
    { duration: '1m', target: 0 }
  ],
  thresholds: {
    http_req_failed: ['rate<0.05'],
    http_req_duration: ['p(95)<500']
  }
};

export default function () {
  const headers = {
    Accept: 'application/json',
    ...(BENCHMARK_KEY ? { 'x-benchmark-key': BENCHMARK_KEY } : {}),
    ...(AUTH_TOKEN ? { Authorization: `Bearer ${AUTH_TOKEN}` } : {})
  };

  const publicUrls = [
    `${BASE_URL}/api/health/live`,
    `${BASE_URL}/api/health/ready`,
    `${BASE_URL}/api/market-rates`
  ];

  const protectedUrls = AUTH_TOKEN
    ? [
        `${BASE_URL}/api/auth/me`,
        `${BASE_URL}/api/bookings/my?page=1&limit=25`,
        `${BASE_URL}/api/batches/my?page=1&limit=25`,
        `${BASE_URL}/api/admin/dashboard-summary`,
        `${BASE_URL}/api/admin/bookings?page=1&limit=25`,
        `${BASE_URL}/api/admin/users?page=1&limit=25`,
        `${BASE_URL}/api/admin/driver/entries?page=1&limit=25`
      ]
    : [];

  const allUrls = [...publicUrls, ...protectedUrls];
  const url = allUrls[Math.floor(Math.random() * allUrls.length)];

  const res = http.get(url, { headers });
  check(res, {
    'status is 200': (r) => r.status === 200
  });

  sleep(0.1);
}
