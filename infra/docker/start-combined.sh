#!/bin/sh
set -u

echo "[combined] Starting NestJS API in foreground..."
(
  sleep 4
  echo "[combined] Starting Python ingestion worker in background..."
  cd /app/services/ingest-worker
  while true; do
    /opt/venv/bin/python -m app.main
    echo "[combined] Worker exited; restarting in 10s..."
    sleep 10
  done
) &

exec node /app/apps/api/dist/main.js
