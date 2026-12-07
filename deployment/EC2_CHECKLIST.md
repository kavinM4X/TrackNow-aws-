# TrackNow – AWS EC2 Production Readiness Checklist

## Infrastructure & Firewall
- [ ] Ubuntu 24.04 LTS `t2.medium` (2 vCPU, 4 GB RAM) provisioned
- [ ] AWS Elastic IP attached to EC2 instance
- [ ] Security Group allows `80`, `443`, and restricted `22` only (port `5000` closed)
- [ ] UFW firewall enabled (`80/tcp`, `443/tcp`, `OpenSSH`)
- [ ] Docker Engine and Docker Compose v2 installed

## MongoDB Atlas
- [ ] EC2 Elastic IP (`/32`) added to MongoDB Atlas Network Access allowlist
- [ ] Production database name confirmed in `MONGODB_URI`
- [ ] Connection pool verified (`maxPoolSize: 25`, `minPoolSize: 2`)
- [ ] Pending `plainPassword` migration reviewed and scheduled (`node scripts/removeLegacyPlainPassword.js --execute` once approved)

## Production Environment Variables
### Backend (`backend/.env.production`)
- [ ] `NODE_ENV=production`
- [ ] `PORT=5000`
- [ ] `MONGODB_URI` set (Atlas `mongodb+srv://...`)
- [ ] `JWT_SECRET` set (32+ random characters)
- [ ] `MASTER_AUTHENTICATOR_SECRET` set (32+ random characters)
- [ ] `BACKUP_ENCRYPTION_KEY` set (32+ random characters or 64 hex chars)
- [ ] `BACKUP_ENABLED=true`, `BACKUP_DIR=./backups`, `BACKUP_RETENTION_MONTHS=12`
- [ ] `FRONTEND_CLIENT_URL` set to confirmed client HTTPS URL
- [ ] `CORS_ORIGIN` set to comma-separated confirmed frontend HTTPS origins
- [ ] `SLOW_QUERY_MS=100`
- [ ] *(Not applicable in this codebase: Cloudinary, Email SMTP, Payment Gateway — none integrated)*

### Root Docker Compose (`.env.production`)
- [ ] `VITE_API_URL=/api`
- [ ] `CLIENT_DOMAIN`, `ADMIN_DOMAIN`, `DRIVER_DOMAIN`, `MASTER_ADMIN_DOMAIN` set to confirmed domains
- [ ] `VITE_CLIENT_APP_URL`, `VITE_ADMIN_APP_URL`, `VITE_DRIVER_APP_URL` set to confirmed HTTPS URLs

### Mobile / Authenticator Builds
- [ ] `client-mobile-app` native build configured with `EXPO_PUBLIC_API_URL` (`https://<client-or-api-domain>/api`)
- [ ] `master-authenticator-app` configured with `EXPO_PUBLIC_MASTER_SECRET` / `VITE_MASTER_SECRET` matching `MASTER_AUTHENTICATOR_SECRET`

## Verification After Deploy
- [ ] `docker compose --env-file .env.production config` passes
- [ ] `docker compose ps` shows `tracknow-backend` and `tracknow-nginx` `healthy`
- [ ] `curl -fsS http://127.0.0.1/nginx-health` returns `ok`
- [ ] `curl -fsS http://127.0.0.1/api/health/ready` returns `{"status":"ready","database":"connected"}`
- [ ] All 4 web frontends load and route `/api/*` through Nginx
- [ ] Existing Render testing deployment left untouched
