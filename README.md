# AI-Powered Knowledge Management SaaS

Multi-tenant RAG platform built with **Next.js (App Router, TypeScript)**, **NestJS**, **PostgreSQL 16 + pgvector + RLS**, **Redis (Streams + Pub/Sub)**, **Python ingestion worker**, **AWS S3 / MinIO**, and **Docker**.

## Monorepo Layout

- `apps/web` — Next.js App Router frontend (auth, org/workspace switcher, live upload queue, SSE streaming chat with inline citations, share pages, admin analytics)
- `apps/api` — NestJS REST + SSE backend (multi-tenant auth & refresh rotation, RBAC + RLS tenant transactions, presigned S3 uploads, Redis Streams producer, hybrid RRF vector+FTS search, grounded citation validator, quota/billing & analytics)
- `services/ingest-worker` — Python 3.11+ Redis Streams worker (`PyMuPDF`, `python-docx`, UTF-8 text parsing, page-preserving token chunker, batch embeddings, DLQ retries, Pub/Sub progress events)
- `packages/shared` — Shared TypeScript contracts, Zod schemas, plan limits, and event envelopes
- `infra/docker/postgres` — Extension initialization, non-superuser `app_user` role, full DDL, seed plans, and RLS policies

## Quick Start (Docker Compose)

1. Copy `.env.example` to `.env` (leave `LLM_PROVIDER=mock` to test without external API keys, or set `LLM_PROVIDER=openai` with `OPENAI_API_KEY`).
2. Start the full stack:
   ```bash
   docker compose up --build -d
   ```
3. Open:
   - Web app: http://localhost:3000
   - API: http://localhost:4000/api/v1/health
   - MinIO Console: http://localhost:9001 (`minioadmin` / `minioadmin`)

## Local Development (Without Running App Containers)

```bash
# 1. Start infrastructure only (Postgres+pgvector, Redis, MinIO)
npm run infra:up

# 2. Install JS dependencies and build shared package
npm install
npm run build --workspace=@ks/shared

# 3. Run API & Web
npm run dev --workspace=@ks/api
npm run dev --workspace=@ks/web

# 4. Run Python ingestion worker
cd services/ingest-worker
pip install -e ".[dev]"
python -m app.main
```

## Testing

```bash
# Python parser & chunker unit tests
python -m pytest services/ingest-worker/tests

# TypeScript build & typecheck
npm run build
```
