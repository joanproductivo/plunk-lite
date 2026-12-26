# Multi-stage Dockerfile for Plunk
# Creates a single image for self-hosting: API and worker behind nginx, which also serves the
# web dashboard as a static export.
# The landing page, the docs and the SMTP relay are not built or shipped.
# Use SERVICE environment variable to specify which service to run

# ============================================
# Stage 1: Dependencies (All dependencies for building)
# ============================================
# Use build platform (AMD64) to install dependencies, avoiding QEMU issues
FROM --platform=$BUILDPLATFORM node:24.24.0-bookworm-slim AS deps
ARG TARGETPLATFORM
ARG BUILDPLATFORM
WORKDIR /app

# Install curl for health checks
RUN apt-get update && apt-get install -y curl && rm -rf /var/lib/apt/lists/*

# Enable Corepack and set pnpm version
RUN corepack enable && corepack prepare pnpm@10.33.3 --activate

# Copy package files for dependency installation
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Copy workspace package.json files
# Every workspace matched by pnpm-workspace.yaml must be present here, even if
# it is never built or run in the image: `pnpm install --frozen-lockfile` does
# not fail if one that another depends on is missing, it leaves a broken link.
COPY apps/api/package.json ./apps/api/
COPY apps/mcp/package.json ./apps/mcp/
COPY apps/smtp/package.json ./apps/smtp/
COPY apps/web/package.json ./apps/web/
COPY apps/landing/package.json ./apps/landing/
COPY apps/wiki/package.json ./apps/wiki/
COPY packages/db/package.json ./packages/db/
COPY packages/ui/package.json ./packages/ui/
COPY packages/shared/package.json ./packages/shared/
COPY packages/types/package.json ./packages/types/
COPY packages/email/package.json ./packages/email/
COPY packages/typescript-config/package.json ./packages/typescript-config/
COPY packages/eslint-config/package.json ./packages/eslint-config/

# Copy wiki source files for postinstall script (fumadocs-mdx)
COPY apps/wiki/content ./apps/wiki/content
COPY apps/wiki/lib ./apps/wiki/lib
COPY apps/wiki/source.config.ts ./apps/wiki/source.config.ts
COPY apps/wiki/mdx-components.tsx ./apps/wiki/mdx-components.tsx
COPY apps/wiki/next.config.mjs ./apps/wiki/next.config.mjs
COPY apps/wiki/tsconfig.json ./apps/wiki/tsconfig.json

# Install dependencies (runs on build platform, fetches binaries for target platform)
# Use a cache mount for the pnpm store to speed up dependency installation
RUN --mount=type=cache,target=/root/.local/share/pnpm/store,sharing=locked \
    echo "Building on $BUILDPLATFORM for $TARGETPLATFORM" && \
    pnpm install --frozen-lockfile

# ============================================
# Stage 1b: Production Dependencies for the API
# ============================================
# Install only production dependencies needed for the API and worker
FROM --platform=$BUILDPLATFORM node:24.24.0-bookworm-slim AS prod-deps
ARG TARGETPLATFORM
ARG BUILDPLATFORM
WORKDIR /app

# Enable Corepack and set pnpm version
RUN corepack enable && corepack prepare pnpm@10.33.3 --activate

# Copy only the manifests the API needs, see the install step below
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/
COPY packages/db/package.json ./packages/db/
COPY packages/shared/package.json ./packages/shared/
COPY packages/types/package.json ./packages/types/
COPY packages/email/package.json ./packages/email/
COPY packages/typescript-config/package.json ./packages/typescript-config/

# Install ONLY production dependencies for api and its workspace dependencies
# This excludes devDependencies and unneeded workspaces (web, landing, wiki, smtp, ui).
# The first install trims the lockfile to the manifests copied above, keeping its
# versions. `--filter` does not do this: with the hoisted linker it still installs
# the frontend dependencies and more than doubles the image.
# It also downloads the registry's metadata (330 MB), which the second mount keeps out of the layer.
RUN --mount=type=cache,target=/root/.local/share/pnpm/store,sharing=locked \
    --mount=type=cache,target=/root/.cache/pnpm,sharing=locked \
    echo "Installing production dependencies for API on $BUILDPLATFORM for $TARGETPLATFORM" && \
    pnpm install --lockfile-only --no-frozen-lockfile && pnpm install --frozen-lockfile --prod

# ============================================
# Stage 2: Builder
# ============================================
# Builder runs on target platform to generate platform-specific artifacts
FROM node:24.24.0-bookworm-slim AS builder
ARG TARGETPLATFORM

# Build-time arguments for URL configuration
# These are only used during the build process, as placeholders baked into the web build
# Runtime URLs are configured via *_DOMAIN and USE_HTTPS environment variables at container startup
ARG API_URI=https://next-api.useplunk.com
ARG DASHBOARD_URI=https://next-app.useplunk.com
ARG LANDING_URI=https://www.useplunk.com
ARG WIKI_URI=https://docs.useplunk.com

WORKDIR /app

# Install OpenSSL for Prisma
RUN apt-get update && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*

# Enable Corepack and set pnpm version
RUN corepack enable && corepack prepare pnpm@10.33.3 --activate

# Copy dependencies from deps stage, including the node_modules inside each workspace
COPY --from=deps /app ./

# ============================================
# OPTIMIZATION: Copy and build in layers for better Docker cache utilization
# Docker will only rebuild from the first changed layer, not everything
# ============================================

# Copy root config files needed for Turbo
COPY turbo.json ./

# Copy manifest generation script
COPY docker/generate-url-manifest.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/generate-url-manifest.sh

# Step 1: Copy and build shared packages (these change less frequently)
# Shared packages are dependencies for apps, so build them first.
#
# Note on @plunk/mcp: despite the name it lives in apps/, and no stage copies
# apps/mcp source into the builder, but its package.json is there, so filter by
# path below: "@plunk/*" would match it and fail. The MCP server is an stdio binary users run via
# `npx @plunk/mcp`; it is published to npm by npm-publish.yml, not shipped here.
COPY packages ./packages
RUN pnpm --filter @plunk/db db:generate
RUN --mount=type=cache,target=/app/.turbo,sharing=locked \
    API_URI=${API_URI} \
    DASHBOARD_URI=${DASHBOARD_URI} \
    LANDING_URI=${LANDING_URI} \
    WIKI_URI=${WIKI_URI} \
    NEXT_PUBLIC_API_URI=${API_URI} \
    NEXT_PUBLIC_DASHBOARD_URI=${DASHBOARD_URI} \
    NEXT_PUBLIC_LANDING_URI=${LANDING_URI} \
    NEXT_PUBLIC_WIKI_URI=${WIKI_URI} \
    pnpm turbo build --filter="./packages/*"

# Step 2: Copy and build API (backend services)
COPY apps/api ./apps/api
RUN --mount=type=cache,target=/app/.turbo,sharing=locked \
    API_URI=${API_URI} \
    DASHBOARD_URI=${DASHBOARD_URI} \
    LANDING_URI=${LANDING_URI} \
    WIKI_URI=${WIKI_URI} \
    NEXT_PUBLIC_API_URI=${API_URI} \
    NEXT_PUBLIC_DASHBOARD_URI=${DASHBOARD_URI} \
    NEXT_PUBLIC_LANDING_URI=${LANDING_URI} \
    NEXT_PUBLIC_WIKI_URI=${WIKI_URI} \
    pnpm turbo build --filter=api

# Step 3: Copy and build Web dashboard (static export to apps/web/out)
COPY apps/web ./apps/web
RUN --mount=type=cache,target=/app/.turbo,sharing=locked \
    API_URI=${API_URI} \
    DASHBOARD_URI=${DASHBOARD_URI} \
    LANDING_URI=${LANDING_URI} \
    WIKI_URI=${WIKI_URI} \
    NEXT_PUBLIC_API_URI=${API_URI} \
    NEXT_PUBLIC_DASHBOARD_URI=${DASHBOARD_URI} \
    NEXT_PUBLIC_LANDING_URI=${LANDING_URI} \
    NEXT_PUBLIC_WIKI_URI=${WIKI_URI} \
    pnpm turbo build --filter=web
# Generate sitemap for web
RUN NEXT_PUBLIC_DASHBOARD_URI=${DASHBOARD_URI} pnpm --filter web sitemap
# Check the export can be served by nginx and list the files with placeholder URLs
RUN generate-url-manifest.sh web /app/apps/web

# Copy any remaining root files (if needed)
COPY . .

# ============================================
# Stage 3: Production Runtime
# ============================================
# The OS release is named (alpine3.24, bookworm-slim) so that a Node bump does not change it too
FROM node:24.24.0-alpine3.24 AS runner
ARG TARGETPLATFORM
ARG BUILDPLATFORM
WORKDIR /app

# Install OpenSSL for Prisma, curl for health checks, nginx, and gettext (for envsubst).
# nginx >= 1.30.7 fixes CVE-2026-123633 and CVE-2026-123007 (HTTP/2); naming the version also
# keeps the build cache from reusing an older nginx layer.
RUN apk add --no-cache openssl curl 'nginx>=1.30.7' gettext

# Install PM2 globally for process management
# Use cache mount and specific version to prevent hangs
RUN --mount=type=cache,target=/root/.npm \
    npm install -g pm2@7.1.2 --prefer-offline --no-audit

# Create non-root user for security
RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 plunk

# Create nginx directories and set permissions
RUN mkdir -p /var/log/nginx /var/lib/nginx /run/nginx && \
    chown -R plunk:nodejs /var/log/nginx /var/lib/nginx /run/nginx /etc/nginx

# ============================================
# Copy the API service with minimal dependencies
# ============================================

# Copy built API service (API and worker)
COPY --from=builder --chown=plunk:nodejs /app/apps/api/dist ./apps/api/dist

# Copy ONLY production dependencies for the API (excludes dev deps and frontend packages),
# including each workspace's package.json and node_modules: the API's express 5 is in apps/api
COPY --from=prod-deps --chown=plunk:nodejs /app ./

# Copy Prisma client from builder (includes generated client with correct platform binaries)
COPY --from=builder --chown=plunk:nodejs /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder --chown=plunk:nodejs /app/node_modules/@prisma ./node_modules/@prisma

# Copy the built shared packages (not source files) that the API needs at runtime
COPY --from=builder --chown=plunk:nodejs /app/packages/db/dist ./packages/db/dist
COPY --from=builder --chown=plunk:nodejs /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=plunk:nodejs /app/packages/email/dist ./packages/email/dist
COPY --from=builder --chown=plunk:nodejs /app/packages/types/dist ./packages/types/dist

# Copy Prisma schema (needed for migrations at runtime)
COPY --from=builder --chown=plunk:nodejs /app/packages/db/prisma ./packages/db/prisma

# ============================================
# Copy the web dashboard as a static export
# ============================================
# nginx serves these files directly: no Node.js process runs for the dashboard.
# The URL manifest stays next to the export, outside the directory nginx serves.
COPY --from=builder --chown=plunk:nodejs /app/apps/web/out ./apps/web/out
COPY --from=builder --chown=plunk:nodejs /app/apps/web/.next/url-manifest.txt ./apps/web/url-manifest.txt

# ============================================
# Copy runtime configuration
# ============================================

# Copy nginx configuration templates and setup script
COPY --chown=plunk:nodejs docker/nginx/ /app/docker/nginx/
RUN chmod +x /app/docker/nginx/setup-nginx.sh

# Copy optimized URL replacement script
COPY --chown=plunk:nodejs docker/replace-urls-optimized.sh /app/docker/
RUN chmod +x /app/docker/replace-urls-optimized.sh

# Copy entrypoint script
COPY --chown=plunk:nodejs docker-entrypoint-nginx.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/docker-entrypoint-nginx.sh

USER plunk

# The builder's Prisma engines are for Debian. Fetch Alpine's migration engine now, so a container
# starts without reaching Prisma's servers; `ls` fails the build if it did not come. The download
# cache holds a second copy (33 MB).
RUN /app/node_modules/.bin/prisma version && \
    ls /app/node_modules/@prisma/engines/schema-engine-linux-musl* && \
    rm -rf ~/.cache/prisma

# Expose nginx port (default 80)
EXPOSE 80

# Health check through nginx
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD curl -f http://localhost:${NGINX_PORT:-80}/ || exit 1

# Default to running all services via entrypoint
ENV SERVICE=all

ENTRYPOINT ["docker-entrypoint-nginx.sh"]
