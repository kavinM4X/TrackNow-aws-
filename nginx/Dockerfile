# Multi-stage build for all 4 TrackNow Vite/React frontends served by Nginx

FROM node:20-alpine AS build-client
WORKDIR /app
COPY frontend-client/package*.json ./
RUN npm ci
COPY frontend-client/ ./
ARG VITE_API_URL=/api
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build

FROM node:20-alpine AS build-admin
WORKDIR /app
COPY frontend-admin/package*.json ./
RUN npm ci
COPY frontend-admin/ ./
ARG VITE_API_URL=/api
ARG VITE_CLIENT_APP_URL=https://app.yourdomain.com
ENV VITE_API_URL=$VITE_API_URL
ENV VITE_CLIENT_APP_URL=$VITE_CLIENT_APP_URL
RUN npm run build

FROM node:20-alpine AS build-driver
WORKDIR /app
COPY frontend-driver/package*.json ./
RUN npm ci
COPY frontend-driver/ ./
ARG VITE_API_URL=/api
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build

FROM node:20-alpine AS build-master-admin
WORKDIR /app
COPY frontend-master-admin/package*.json ./
RUN npm ci
COPY frontend-master-admin/ ./
ARG VITE_API_URL=/api
ARG VITE_CLIENT_APP_URL=https://app.yourdomain.com
ARG VITE_ADMIN_APP_URL=https://admin.yourdomain.com
ARG VITE_DRIVER_APP_URL=https://driver.yourdomain.com
ENV VITE_API_URL=$VITE_API_URL
ENV VITE_CLIENT_APP_URL=$VITE_CLIENT_APP_URL
ENV VITE_ADMIN_APP_URL=$VITE_ADMIN_APP_URL
ENV VITE_DRIVER_APP_URL=$VITE_DRIVER_APP_URL
RUN npm run build

FROM nginx:1.27-alpine
RUN rm -f /etc/nginx/conf.d/default.conf
COPY nginx/nginx.conf /etc/nginx/conf.d/tracknow.conf
COPY --from=build-client /app/dist /usr/share/nginx/html/client
COPY --from=build-admin /app/dist /usr/share/nginx/html/admin
COPY --from=build-driver /app/dist /usr/share/nginx/html/driver
COPY --from=build-master-admin /app/dist /usr/share/nginx/html/master-admin

EXPOSE 80 443

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1/nginx-health || exit 1
