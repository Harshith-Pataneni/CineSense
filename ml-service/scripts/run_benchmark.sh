#!/usr/bin/env bash
# Stage 2 benchmark driver: TF-IDF + MiniLM on all templates, then the other
# encoders on MiniLM's best template (full grid is too slow on CPU; see experiments.md).
set -euo pipefail
cd "$(dirname "$0")/.."
PY=.venv/Scripts/python
$PY scripts/build_embeddings.py benchmark --encoders minilm
BEST=$($PY -c "import json;r=[x for x in json.load(open('reports/encoder_benchmark.json')) if x['encoder']=='minilm'];print(max(r,key=lambda x:x['recall@10'])['template'])")
echo "best minilm template: $BEST"
$PY scripts/build_embeddings.py benchmark --encoders bge-small e5-small gte-small --templates "$BEST" --no-tfidf
