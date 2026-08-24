# SmritiAI Runtime

SmritiAI is an agentic AI runtime that operates over a secure 10-stage query execution pipeline, complete with relational database persistence (Drizzle/PostgreSQL), vector-based episodic memory (Qdrant), caching layers (Upstash Redis), and a Model Context Protocol (MCP) server.

---

## 🚀 Deployment Guide

SmritiAI can be deployed on **Cloudflare (Workers & Pages)**, **Vercel**, or a **VPS (Virtual Private Server)**.

### 1. Cloudflare Deployment (Edge / Serverless)

This is the recommended deployment for low-latency edge execution.

#### API Worker (Hono)
1. Configure environment variables in the dashboard or deploy with wrangler:
   ```bash
   npx wrangler deploy --env production
   ```
2. Set secret keys securely:
   ```bash
   npx wrangler secret put MASTER_SECRET
   npx wrangler secret put DATABASE_URL
   npx wrangler secret put CLERK_SECRET_KEY
   npx wrangler secret put QDRANT_URL
   npx wrangler secret put QDRANT_API_KEY
   npx wrangler secret put UPSTASH_REDIS_REST_URL
   npx wrangler secret put UPSTASH_REDIS_REST_TOKEN
   ```

#### Web App (Cloudflare Pages)
1. Connect your GitHub repository to Cloudflare Pages.
2. Select the framework preset: **Next.js**.
3. Set the build command to `corepack pnpm build` and output directory to `apps/web/.next`.
4. Configure environment variables:
   * `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`
   * `NEXT_PUBLIC_API_URL` (point to your deployed Cloudflare API Worker)

---

### 2. Vercel Deployment

Perfect for deploying the Next.js UI front-end alongside serverless API functions.

1. Install Vercel CLI or import the project directly via Vercel Dashboard.
2. Link the project and select the workspace project `apps/web`.
3. Set the build command to `pnpm build` and target output to standard Next.js directory.
4. Set up Environment Variables:
   * `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`
   * `NEXT_PUBLIC_API_URL` (points to the hosted Hono API URL)

---

### 3. VPS Deployment (Traditional Server / PM2)

Deploying on a custom Ubuntu/Debian Linux VPS using Docker and PM2.

#### Prerequisite Services (Docker Compose)
Create a `docker-compose.yml` to provision PostgreSQL, Qdrant, and Redis:
```yaml
version: '3.8'
services:
  postgres:
    image: postgres:15
    environment:
      POSTGRES_DB: smritiai
      POSTGRES_PASSWORD: securepassword
    ports:
      - "5432:5432"
  qdrant:
    image: qdrant/qdrant:latest
    ports:
      - "6333:6333"
  redis:
    image: redis:alpine
    ports:
      - "6379:6379"
```

#### Run Applications via PM2
1. Install dependencies and build the workspace:
   ```bash
   corepack pnpm install
   corepack pnpm build
   ```
2. Configure `.env` in the root directory:
   ```env
   NODE_ENV=production
   PORT=8787
   DATABASE_URL=postgres://postgres:securepassword@localhost:5432/smritiai
   QDRANT_URL=http://localhost:6333
   UPSTASH_REDIS_REST_URL=http://localhost:6379
   # Add auth variables
   ```
3. Apply database migrations. When the schema changes, generate a new migration first; then apply pending migrations:
   ```bash
   corepack pnpm --filter @smriti/db db:generate
   corepack pnpm --filter @smriti/db db:migrate
   ```
   `db:migrate` is the standard non-interactive workflow and applies migration files from `packages/db/migrations/`. For quick local prototyping only, `corepack pnpm --filter @smriti/db db:push` compares the schema to a live database and may prompt interactively.
4. Start Hono API and Next.js app using PM2:
   ```bash
   pm2 start packages/api/dist/server.js --name "smriti-api"
   pm2 start node_modules/next/dist/bin/next --apps apps/web/node_modules -- name "smriti-web" -- start
   ```

---

## ⚙️ Default Model & Configurations

By default, SmritiAI comes configured to boot with the following parameters:

* **Provider Reference**: `dev-openai-compatible`
* **Tier**: `balanced`
* **Temperature**: `0.2` (balanced between creative expansion and factual correctness)
* **Top-P**: `1.0`
* **Max Completion Tokens**: `1024`
* **System Prompt**: `Respond as Smriti. Be concise, direct, and transparent about runtime state.`
* **Memory Config**:
  * `enabled`: `true`
  * `episodicTtlDays`: `30`
  * `autoMemoryThreshold`: `0.4`
* **Token Policy Limits**:
  * `hardLimit`: `8192` tokens
  * `responseReserve`: `1024` tokens
  * `memoryBudget`: `1500` tokens
  * `skillBudget`: `1000` tokens
  * `compressionThreshold`: `0.85` (85%)
