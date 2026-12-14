FROM node:22-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
RUN npm run build
FROM base AS run
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client && rm -rf /var/lib/apt/lists/*
COPY --from=build /app ./
EXPOSE 3000
# Applique les migrations + le durcissement PostgreSQL, puis démarre sur le port configuré (3000 par défaut)
CMD ["sh", "-c", "./node_modules/.bin/tsx scripts/migrate.ts && exec ./node_modules/.bin/next start -p ${PORT:-3000}"]
