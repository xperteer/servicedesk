# syntax=docker/dockerfile:1
# Ein Image für Web-Anwendung, Worker und Migrationen (unterschiedliche Startbefehle, siehe docker-compose.yml).

FROM node:22-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# ── Abhängigkeiten ──
FROM base AS deps
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
# postinstall führt `prisma generate` aus; DATABASE_URL wird dafür nicht benötigt.
RUN npm ci

# ── Build ──
FROM deps AS build
COPY . .
RUN npx prisma generate && npx next build

# ── Laufzeit ──
FROM base AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    STORAGE_DIR=/data/storage
RUN groupadd --system app && useradd --system --gid app --home-dir /app app \
  && mkdir -p /data/storage && chown -R app:app /data /app
COPY --from=build --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/.next ./.next
# Statische Dateien: Web-App-Manifest, Symbole und der Service Worker für Web Push (public/sw.js).
COPY --from=build --chown=app:app /app/public ./public
COPY --from=build --chown=app:app /app/src ./src
COPY --from=build --chown=app:app /app/prisma ./prisma
COPY --from=build --chown=app:app /app/package.json /app/prisma.config.ts /app/tsconfig.json /app/next.config.ts ./
USER app
EXPOSE 3000
VOLUME ["/data/storage"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npx", "next", "start"]
