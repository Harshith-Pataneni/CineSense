# CineSense developer commands. On Windows run these from Git Bash.
PY ?= ml-service/.venv/Scripts/python
ifeq ($(OS),)
  PY = ml-service/.venv/bin/python
endif

.PHONY: dev up down test test-ml test-backend ingest embed split baselines train hybrid eval agent-eval ws-load

up:            ## full stack in Docker
	docker compose up --build

down:
	docker compose down

dev:           ## local: ML service + gateway (two processes)
	cd ml-service && ../$(PY) -m uvicorn app.main:app --port 8000 & \
	cd backend && npm run dev

test: test-ml test-backend

test-ml:
	cd ml-service && ../$(PY) -m pytest -q

test-backend:
	cd backend && npm test

ingest:        ## Stage 1: catalog (cached, idempotent)
	cd ml-service && ../$(PY) scripts/ingest.py all

embed:         ## Stage 2: benchmark + build artifacts/v1
	cd ml-service && bash scripts/run_benchmark.sh

split:         ## Stage 3: frozen temporal split
	cd ml-service && ../$(PY) -m cinesense_rec.eval.run --make-split

baselines:
	cd ml-service && ../$(PY) -m cinesense_rec.eval.run --model all_baselines --split val --table docs/results_baselines_val.md

train:         ## Stage 4: MF-BPR + two-tower
	cd ml-service && ../$(PY) scripts/train_two_tower.py

hybrid:        ## Stage 5: tune + ablate + MMR sweep
	cd ml-service && ../$(PY) scripts/tune_hybrid.py

eval:          ## Stage 12: final test-split numbers (run once)
	cd ml-service && ../$(PY) scripts/final_eval.py

agent-eval:
	node evals/run_extractor.js && node evals/run_scenarios.js

ws-load:
	cd backend && node scripts/ws_load.js 50
