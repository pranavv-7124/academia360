#!/bin/sh
# Start Academia 360 on a test server whose disk is wiped on restart (Render, or a Hugging Face Space).
# Uploaded files are copied into the database (MIRROR_FILES_TO_DB) and put back on disk when they are next opened.
set -e
cd /app/backend

alembic upgrade head

# A signing key kept in the database, so sign-ins survive restarts without a secret to set by hand.
if [ -z "$SECRET_KEY" ]; then
  SECRET_KEY="$(python -m app.cli server-secret)"
  export SECRET_KEY
fi

# Demo college, classes and logins (once). Seeded without the AI key, so seeding never spends AI quota.
if [ "${SEED_DEMO:-1}" = "1" ]; then
  if [ -z "$DEMO_PASSWORD" ]; then
    echo "Set the DEMO_PASSWORD secret before seeding demo accounts on a server other people can reach." >&2
    exit 1
  fi
  GEMINI_API_KEY= ANTHROPIC_API_KEY= DEMO_COLLEGE="${DEMO_COLLEGE:-mitadt}" python seed_demo.py
fi

exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-7860}" --workers "${WORKERS:-1}" --proxy-headers --forwarded-allow-ips="*"
