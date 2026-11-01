# Backend image for Cloud Run. Built from the repo root: gcloud run deploy --source .
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
WORKDIR /app/backend
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY backend/ ./
# Data lives on the container disk, so changes are lost on restart. deploy-seed/ (see scripts/make-deploy-seed.sh) is
# copied into /data whenever /data/db is empty, so every start begins with the same indexed data.
COPY deploy-seed/ /seed/
ENV DATA_DIR=/data PATH="/app/backend/.venv/bin:$PATH"
RUN mkdir -p /data/db /data/logs /data/failed /data/raw
# Cloud Run injects $PORT
CMD ["sh", "-c", "if [ -d /seed/db ] && [ -z \"$(ls -A /data/db)\" ]; then cp -R /seed/. /data/; fi; exec uvicorn api.app:app --host 0.0.0.0 --port ${PORT:-8000}"]
