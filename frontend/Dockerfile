# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# Mainline (1.31) rather than stable: stable 1.30.6 has unfixed-in-image nginx CVEs (fixed in 1.30.7,
# not yet published as an image). Revisit when a newer stable image ships.
FROM nginxinc/nginx-unprivileged:1.31-alpine
# Pick up OS security fixes published after the base image was built (Trivy image scan).
USER root
RUN apk upgrade --no-cache
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY security-headers.conf /etc/nginx/security-headers.conf
COPY content-security-policy.conf /etc/nginx/content-security-policy.conf
COPY swagger-content-security-policy.conf /etc/nginx/swagger-content-security-policy.conf
COPY --from=build /app/dist /usr/share/nginx/html
USER 101
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
