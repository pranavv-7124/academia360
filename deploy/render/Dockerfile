# Academia 360 test server on Render (free plan: 512 MB of memory, disk wiped on restart).
# Slim build: no PyTorch. The marking model's classic scorer is trained during the build on the public marked-answer
# datasets; Gemini does the main marking and the local model gives the second opinion. Uploaded files are kept in
# the database (MIRROR_FILES_TO_DB), so they survive restarts. Build context: the repository root (see render.yaml).

FROM node:22-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim AS model
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HOME=/tmp/hf LOKY_MAX_CPU_COUNT=1
RUN pip install --no-cache-dir "datasets>=2.20" "scikit-learn>=1.4" "pandas>=2.2" "pyarrow>=15" "joblib>=1.3" \
    "rapidfuzz>=3.6" matplotlib
COPY ml /ml
WORKDIR /ml
RUN python -m gradesense_ml.train --sources asag2024 --cross off --out /model --reports /model-report

FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 AUTO_CREATE_TABLES=false MIRROR_FILES_TO_DB=true \
    STORAGE_DIR=/home/app/storage PYTHONPATH=/app/backend:/app/ml MALLOC_ARENA_MAX=2 LOKY_MAX_CPU_COUNT=1
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ ./
RUN python -m app.services.faces --download
COPY ml/gradesense_ml /app/ml/gradesense_ml
COPY --from=web /web/dist /app/frontend/dist
COPY --from=model /model /app/ml/models/latest
COPY deploy/start.sh /app/start.sh
RUN useradd --create-home --uid 10001 app && mkdir -p /home/app/storage && chown -R app /app /home/app \
    && chmod +x /app/start.sh
USER app
EXPOSE 10000
CMD ["/app/start.sh"]
