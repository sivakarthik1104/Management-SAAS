# Production Deployment Guide

Deploy the entire **AI-Powered Knowledge Management SaaS** without needing Docker Desktop on your laptop using managed free/low-cost cloud services.

## Recommended Stack

| Service | Provider | Notes |
|---|---|---|
| **PostgreSQL + `pgvector`** | [Neon](https://neon.tech) or [Supabase](https://supabase.com) | Enable `vector`, `pgcrypto`, `citext` extensions |
| **Redis (Streams + Pub/Sub)** | [Upstash](https://upstash.com) | Use the `rediss://...` TLS connection URL |
| **Object Storage (S3)** | [Cloudflare R2](https://developers.cloudflare.com/r2/) or **AWS S3** | Add CORS rule allowing browser `PUT` / `GET` from your Vercel domain |
| **NestJS API + Python Worker** | [Render](https://render.com) (using `render.yaml`) or [Railway](https://railway.app) | Both build straight from our Dockerfiles |
| **Next.js Web App** | [Vercel](https://vercel.com) | Root directory: `apps/web` |

---

## Step 1: Push Project to GitHub

From `C:\Users\Abhi\.gemini\antigravity\scratch\knowledge-saas`:

```powershell
git init
git add .
git commit -m "Initial commit: AI Knowledge Management SaaS"
git branch -M main
git remote add origin https://github.com/<YOUR_USER>/<YOUR_REPO>.git
git push -u origin main
```

---

## Step 2: Provision PostgreSQL + `pgvector` (Neon or Supabase)

1. Create a PostgreSQL 16 database.
2. Open the **SQL Editor** and run:
   1. `infra/docker/postgres/init.sql` (if your provider restricts `CREATE ROLE app_user`, change the password to a strong secret or run `001_schema.sql` and update the role name in `GRANT` / `POLICY` statements to your DB user).
   2. `infra/docker/postgres/001_schema.sql`.
3. Copy your pooled/SSL connection strings:
   - `DATABASE_URL` = non-superuser `app_user` connection string (so PostgreSQL RLS is enforced!)
   - `DATABASE_ADMIN_URL` = owner/admin connection string (used for `/health` & migrations)

> **Security tip:** Never use the default `app_password` in production — replace it in `init.sql` before running.

---

## Step 3: Provision Redis (Upstash)

1. Create a Redis database in [Upstash](https://upstash.com) (same region as your API/Worker).
2. Copy the **`REDIS_URL`** starting with `rediss://...`.

---

## Step 4: Provision Object Storage (AWS S3 or Cloudflare R2)

1. Create a **private** bucket (e.g., `knowledge-docs-prod`).
2. Add a **CORS policy** allowing your frontend origin to upload/preview directly via presigned URLs:
   ```json
   [
     {
       "AllowedOrigins": ["https://your-app.vercel.app"],
       "AllowedMethods": ["GET", "PUT", "HEAD"],
       "AllowedHeaders": ["*"],
       "MaxAgeSeconds": 3000
     }
   ]
   ```
3. Create an access key scoped to this bucket.
   - For **AWS S3**: leave `S3_ENDPOINT` empty, set `S3_REGION=us-east-1`, `S3_FORCE_PATH_STYLE=false`.
   - For **Cloudflare R2**: set `S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, `S3_REGION=auto`, `S3_FORCE_PATH_STYLE=true`.

---

## Step 5: Deploy API + Python Worker on Render

1. Go to [Render Dashboard](https://dashboard.render.com) → **New → Blueprint**.
2. Connect your GitHub repo — Render auto-detects `render.yaml` and creates:
   - `knowledge-saas-api` (from `apps/api/Dockerfile`)
   - `knowledge-saas-ingest-worker` (from `services/ingest-worker/Dockerfile`)
3. Fill in the prompted environment variables (`DATABASE_URL`, `DATABASE_ADMIN_URL`, `REDIS_URL`, `S3_*`).
4. Set `LLM_PROVIDER=openai` and `OPENAI_API_KEY=...` (or leave `LLM_PROVIDER=mock` to demo without API costs).
5. Once live, note your API URL, e.g. `https://knowledge-saas-api.onrender.com`.
6. Verify:
   ```
   https://knowledge-saas-api.onrender.com/api/v1/health
   ```
   Expected response: `{"status":"ok","services":{"postgres":true,"redis":true},...}`.

*(Alternatively, on **Railway**: create two services from the same GitHub repo pointing to `apps/api/Dockerfile` and `services/ingest-worker/Dockerfile` with the same env vars.)*

---

## Step 6: Deploy Next.js Web App on Vercel

1. Go to [Vercel](https://vercel.com/new) → import your GitHub repo.
2. **IMPORTANT Monorepo Settings:**
   - **Root Directory:** `apps/web`
   - **Build Command:** `cd ../.. && npm run build --workspace=@ks/shared && npm run build --workspace=@ks/web`
   - **Install Command:** `cd ../.. && npm install`
3. Add Environment Variable:
   - `NEXT_PUBLIC_API_URL=https://knowledge-saas-api.onrender.com/api/v1`
4. Deploy and copy your Vercel URL (e.g., `https://knowledge-saas.vercel.app`).
5. Go back to **Render → `knowledge-saas-api` → Environment** and set:
   - `APP_URL=https://knowledge-saas.vercel.app`
   - `CORS_ORIGIN=https://knowledge-saas.vercel.app`
   - `COOKIE_SECURE=true`
6. Update your S3/R2 CORS `AllowedOrigins` to match your Vercel URL.

---

## Step 7: Optional — Live Stripe Billing

1. Create Products/Prices in Stripe for `Pro` and `Team`, then update `plans.stripe_price_id` in Postgres.
2. Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` on the API service.
3. Point a Stripe webhook to `https://knowledge-saas-api.onrender.com/api/v1/webhooks/stripe` for:
   - `checkout.session.completed`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`

## Post-Deploy Checklist
- [ ] `GET /api/v1/health` returns `{"status":"ok","services":{"postgres":true,"redis":true}}`
- [ ] Register account → creates org, workspace & Free subscription
- [ ] Upload a PDF/TXT → transitions `queued → processing → ready` live via SSE
- [ ] Ask a question → streams grounded answer with clickable `[S1]` citation & inline preview
- [ ] Share link opens cleanly in an incognito window
- [ ] Admin Analytics tab displays tokens, storage, models, top users & audit logs
