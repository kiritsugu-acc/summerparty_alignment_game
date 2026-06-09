# syntax=docker/dockerfile:1

# ---- build stage: install production deps (compiles native modules if no prebuilt binary) ----
FROM node:22-bookworm-slim AS build
WORKDIR /app

# Toolchain for building native deps (better-sqlite3, @ngrok/ngrok) from source
# when a prebuilt binary isn't available for this platform.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# ---- runtime stage: slim image with just app + node_modules ----
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app

COPY --from=build /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY server.js ./
COPY lib ./lib
COPY public ./public

# SQLite database lives here; mount a volume to persist it across restarts.
RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 3000
CMD ["node", "server.js"]
