# CineSense ML service: CPU-only torch + the query encoder baked into the image.
# Artifacts (embeddings, two-tower weights) are mounted at /app/artifacts.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HOME=/models PIP_NO_CACHE_DIR=1
WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt

# Pre-download the query encoder so the first request doesn't hit the network.
ARG ENCODER_ID=sentence-transformers/all-MiniLM-L6-v2
RUN python -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('${ENCODER_ID}')"

COPY cinesense_rec ./cinesense_rec
COPY app ./app
COPY config ./config

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health')"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
