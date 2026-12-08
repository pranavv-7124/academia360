# Academia 360: one image with the API and the built web app.
FROM node:22-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 AUTO_CREATE_TABLES=false
WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ ./
RUN python -m app.services.faces --download
COPY --from=web /web/dist /app/frontend/dist
RUN useradd --create-home --uid 10001 app && mkdir -p /data/storage && chown -R app /data /app
USER app
ENV STORAGE_DIR=/data/storage
EXPOSE 8000
# Apply migrations, then serve with several workers.
CMD ["sh", "-c", "alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers ${WORKERS:-2} --proxy-headers"]
