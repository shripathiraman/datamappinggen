#!/bin/sh
# Apply migrations (US-101), then start the API. Admin bootstrap runs in the app lifespan.
set -e
alembic upgrade head
exec uvicorn src.main:app --host 0.0.0.0 --port 8000 --proxy-headers --forwarded-allow-ips='*'
