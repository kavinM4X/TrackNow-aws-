# TrackNow – AWS EC2 Production Deployment Guide

Target Infrastructure:
- **OS:** Ubuntu 24.04 LTS
- **Instance:** AWS EC2 `t2.medium` (2 vCPU, 4 GB RAM) + Elastic IP
- **Runtime:** Docker Engine + Docker Compose v2
- **Reverse Proxy:** Nginx (inside `nginx` container)
- **Database:** MongoDB Atlas (external)

---

## 1. Ubuntu 24.04 LTS Server Preparation

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y git curl ca-certificates gnupg ufw
```

### Firewall Configuration (UFW + AWS Security Group)
Allow only SSH (restricted to your IP), HTTP (80), and HTTPS (443). **Never** expose port `5000` publicly.

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status
```

In AWS EC2 **Security Groups**:
- Inbound: `22` (your IP), `80` (`0.0.0.0/0`), `443` (`0.0.0.0/0`).
- Port `5000`: **No inbound rule** (internal Docker network only).

---

## 2. Install Docker Engine & Docker Compose

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
newgrp docker

docker --version
docker compose version
```

---

## 3. MongoDB Atlas Readiness

1. Allocate and attach an **AWS Elastic IP** to your EC2 instance.
2. In **MongoDB Atlas → Network Access**, add the EC2 **Elastic IP** (`/32`).
3. Confirm your `MONGODB_URI` targets the intended production database name (e.g., `/Tracknow`) and uses `mongodb+srv://...`.
4. Verify connection pool settings in `backend/db.js` (`maxPoolSize: 25`, `minPoolSize: 2`, `serverSelectionTimeoutMS: 5000`, `socketTimeoutMS: 45000`).

---

## 4. Environment Configuration

1. Clone the repository on EC2:
   ```bash
   git clone <your-repo-url> TrackNow
   cd TrackNow
   ```
2. Create root `.env.production` from `deployment/.env.production.example` (for Docker Compose build args and Nginx domain routing).
3. Create `backend/.env.production` from `backend/.env.example` and populate:
   - `MONGODB_URI`
   - `JWT_SECRET` (32+ random chars)
   - `MASTER_AUTHENTICATOR_SECRET` (32+ random chars)
   - `BACKUP_ENCRYPTION_KEY` (32+ random chars or 64 hex chars)
   - `FRONTEND_CLIENT_URL` (your confirmed client HTTPS URL)
   - `CORS_ORIGIN` (comma-separated list of your confirmed frontend HTTPS origins)

**Never commit `.env.production` files to Git.**

---

## 5. Nginx Domain Configuration & Deployment

`nginx/tracknow.conf.template` uses `${CLIENT_DOMAIN}`, `${ADMIN_DOMAIN}`, `${DRIVER_DOMAIN}`, and `${MASTER_ADMIN_DOMAIN}` populated at container startup via `envsubst`.

1. Validate Docker Compose configuration:
   ```bash
   docker compose --env-file .env.production config
   ```
2. Build and start the stack:
   ```bash
   docker compose --env-file .env.production up -d --build
   ```
3. Check container status and logs:
   ```bash
   docker compose ps
   docker compose logs -f --tail=50
   ```

---

## 6. Health Checks & Verification

```bash
# Nginx health
curl -fsS http://127.0.0.1/nginx-health

# Backend liveness & readiness (through Nginx)
curl -fsS http://127.0.0.1/api/health/live
curl -fsS http://127.0.0.1/api/health/ready
```

Verify port `5000` is NOT reachable from outside the EC2 instance.

---

## 7. SSL / TLS Setup (Only After DNS Records Are Confirmed)

Do not enable TLS until DNS `A` records for all four domains resolve to your EC2 Elastic IP:

1. Install Certbot on the Ubuntu host or run a Certbot container against `/etc/letsencrypt`.
2. Stop Nginx temporarily (or use `--webroot`), obtain certificates for your confirmed domains:
   ```bash
   sudo apt install -y certbot
   sudo certbot certonly --standalone -d <client-domain> -d <admin-domain> -d <driver-domain> -d <master-domain>
   ```
3. Mount `/etc/letsencrypt` into the `nginx` container in `docker-compose.yml` and add `listen 443 ssl;` server blocks in `nginx/tracknow.conf.template`.
4. Reload Nginx: `docker compose exec nginx nginx -s reload`.

---

## 8. Backup Verification

Backups are written to the Docker volume `backend_backups` (`/app/backups`) encrypted with AES-256-GCM (`BACKUP_ENCRYPTION_KEY`), with `0o700` directory and `0o600` file permissions.

- Trigger a manual backup (Master Admin): `POST /api/admin/backups/run`
- Verify encrypted `.json.enc` files exist in the volume:
  ```bash
  docker compose exec backend ls -la /app/backups
  ```

---

## 9. Rollback Procedure

```bash
# 1. Check recent commits
git log --oneline -5

# 2. Revert to previous known-good commit
git checkout <previous-commit-sha>

# 3. Rebuild and restart containers
docker compose --env-file .env.production up -d --build
```
