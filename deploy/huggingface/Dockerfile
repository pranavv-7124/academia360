# Academia 360 test server for a Hugging Face Space (Docker SDK).
# Builds the app straight from GitHub at the commit named in REF, and trains the marking model during the build
# on the public marked-answer datasets (the classic scorer, which trains in minutes on a CPU; Gemini does the main
# marking, the local model gives the second opinion). To move the server to a newer version, change REF and save.
ARG REPO=https://github.com/pranavv-7124/academia360.git
ARG REF=main

FROM node:22-slim AS src
ARG REPO
ARG REF
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
RUN git init /src && cd /src && git remote add origin "$REPO" && git fetch --depth 1 origin "$REF" && git checkout FETCH_HEAD
WORKDIR /src/frontend
RUN npm ci --no-audit --no-fund && npm run build

FROM python:3.12-slim AS model
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HOME=/tmp/hf LOKY_MAX_CPU_COUNT=1
COPY --from=src /src/ml /ml
WORKDIR /ml
RUN pip install --no-cache-dir "datasets>=2.20" "scikit-learn>=1.4" "pandas>=2.2" "pyarrow>=15" "joblib>=1.3" \
    "rapidfuzz>=3.6" matplotlib
RUN python -m gradesense_ml.train --sources asag2024 --cross off --out /model --reports /model-report

FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 AUTO_CREATE_TABLES=false \
    MIRROR_FILES_TO_DB=true STORAGE_DIR=/home/user/storage HF_HOME=/home/user/.cache/huggingface \
    PYTHONPATH=/app/backend:/app/ml PORT=7860
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/backend
COPY --from=src /src/backend/requirements.txt ./
# The marking model runs on the CPU here, so the CPU build of PyTorch is enough (and much smaller).
RUN pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir -r requirements.txt "transformers>=4.44" pillow
COPY --from=src /src/backend/ ./
COPY --from=src /src/frontend/dist /app/frontend/dist
COPY --from=src /src/ml/gradesense_ml /app/ml/gradesense_ml
COPY --from=src /src/deploy/start.sh /app/start.sh
RUN python -m app.services.faces --download
COPY --from=model /model /app/ml/models/latest
# Spaces run the container as user 1000
RUN useradd --create-home --uid 1000 user && mkdir -p /home/user/storage && chown -R user /app /home/user \
    && chmod +x /app/start.sh
USER user
EXPOSE 7860
CMD ["/app/start.sh"]
