"""Stage 5: tune hybrid weights on validation, sweep MMR lambda, ablate, freeze config.

    python scripts/tune_hybrid.py [--trials 40] [--users 3000] [--version v1]

The mood weight cannot be tuned offline (MovieLens has no mood text); it keeps its
hand-set value and is judged by the agent evaluation instead (stated in results.md).
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from cinesense_rec.config import ARTIFACTS_DIR, ML_ROOT, REPO_ROOT, REPORTS_DIR  # noqa: E402
from cinesense_rec.eval import harness  # noqa: E402
from cinesense_rec.eval.run import eval_universe_keys  # noqa: E402
from cinesense_rec.eval.split import load_eval_data  # noqa: E402
from cinesense_rec.models.tt_runtime import TwoTowerRuntime  # noqa: E402
from cinesense_rec.scoring import core  # noqa: E402
from cinesense_rec.scoring.hybrid import ScoringConfig  # noqa: E402
from cinesense_rec.scoring.offline import HybridRec  # noqa: E402

CONFIG = ML_ROOT / "config" / "scoring.yaml"
FIG = REPO_ROOT / "docs" / "figures"
LAMBDAS = (1.0, 0.9, 0.8, 0.7, 0.6, 0.5)
ABLATE = ("tt", "content", "quality", "popularity", "recency", "genre")
COLD_LENGTHS = (1, 2, 3, 4)


def summary(r: dict) -> dict:
    return {k: r[k] for k in ("ndcg@10", "ndcg@10_ci95", "recall@50", "coverage@10", "ild@10", "avg_pop_rank@10", "long_tail_share@10")}


def sample_weights(rng, base: core.Weights, keys) -> core.Weights:
    w = base.as_dict()
    raw = rng.dirichlet(np.ones(len(keys)))
    for k, v in zip(keys, raw):
        w[k] = round(float(v), 3)
    return core.Weights.from_dict(w)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--version", default="v1")
    p.add_argument("--trials", type=int, default=40)
    p.add_argument("--users", type=int, default=3000)
    a = p.parse_args()
    t0 = time.perf_counter()
    raw = yaml.safe_load(CONFIG.read_text())
    cfg = ScoringConfig.from_dict(raw)
    data = load_eval_data(eval_universe_keys(a.version))
    items = harness.load_item_info(data, a.version)
    art = ARTIFACTS_DIR / a.version
    tt = TwoTowerRuntime(art / "model", np.load(art / "content_emb.npy"))
    rng = np.random.default_rng(0)
    U = a.users
    report: dict = {"split_hash": data.split_hash, "users": U}

    def run(name, weights=None, preset=None, lam=None, diversify=False, history_fn=None, conf=cfg, model_tt=tt):
        m = HybridRec(conf, model_tt, name=name, preset=preset, weights=weights, mmr_lambda=lam, diversify=diversify).fit(data, items)
        return harness.evaluate(m, data, items, "val", max_users=U, history_fn=history_fn)

    # ---- 1. half-life of the event-weight decay (MovieLens histories span years) ----
    best_hl, best_score = cfg.half_life_days, -1
    for hl in (90, 365, 1095, 3650):
        c = ScoringConfig.from_dict({**raw, "half_life_days": hl})
        s = run(f"hl{hl}", preset="personalized", conf=c)["ndcg@10"]
        print(f"  half_life {hl:5d}d -> {s:.4f}")
        if s > best_score:
            best_hl, best_score = hl, s
    raw["half_life_days"] = best_hl
    cfg = ScoringConfig.from_dict(raw)
    report["half_life_days"] = best_hl

    # ---- 2. personalized preset: random search over weights (no MMR) ----
    keys = ["tt", "content", "quality", "popularity", "recency", "genre"]
    base = cfg.presets["personalized"]
    best_w, best = base, run("hand-set", weights=base)["ndcg@10"]
    trials = [{"weights": base.as_dict(), "ndcg@10": best}]
    print(f"  personalized hand-set -> {best:.4f}")
    for i in range(a.trials):
        w = sample_weights(rng, base, keys)
        s = run(f"trial{i}", weights=w)["ndcg@10"]
        trials.append({"weights": w.as_dict(), "ndcg@10": s})
        if s > best:
            best, best_w = s, w
            print(f"  trial {i:2d} new best {s:.4f} {w.as_dict()}")
    report["personalized_search"] = {"best": best_w.as_dict(), "best_ndcg@10": best, "trials": trials}
    raw["presets"]["personalized"] = {**best_w.as_dict(), "mood": 0.0}

    # ---- 3. cold-start preset on truncated histories (1-4 positives) ----
    cold_keys = ["content", "quality", "popularity", "recency", "genre"]
    cbase = cfg.presets["cold_start"]

    def cold_score(w):
        return float(np.mean([run(f"cold{n}", weights=w, preset="cold_start", history_fn=(lambda h, n=n: h.iloc[-n:]))["ndcg@10"]
                              for n in COLD_LENGTHS]))
    best_cw, best_c = cbase, cold_score(cbase)
    print(f"  cold-start hand-set -> {best_c:.4f}")
    for i in range(max(10, a.trials // 3)):
        w = sample_weights(rng, cbase, cold_keys)
        s = cold_score(w)
        if s > best_c:
            best_c, best_cw = s, w
            print(f"  cold trial {i:2d} new best {s:.4f} {w.as_dict()}")
    report["cold_start_search"] = {"best": best_cw.as_dict(), "best_ndcg@10_avg_len1-4": best_c}
    raw["presets"]["cold_start"] = {**best_cw.as_dict(), "tt": 0.0, "mood": 0.0}
    cfg = ScoringConfig.from_dict(raw)

    # ---- 4. MMR lambda sweep: accuracy vs intra-list diversity ----
    sweep = []
    for lam in LAMBDAS:
        r = run(f"mmr{lam}", preset="personalized", lam=lam, diversify=True)
        sweep.append({"lambda": lam, **summary(r)})
        print(f"  lambda {lam:.1f} -> ndcg {r['ndcg@10']:.4f} ild {r['ild@10']:.4f}")
    # Knee: the most diverse lambda that keeps >= 97% of the no-diversity NDCG.
    ref = sweep[0]["ndcg@10"]
    chosen = min((s for s in sweep if s["ndcg@10"] >= 0.97 * ref), key=lambda s: s["lambda"])
    raw["mmr_lambda"] = chosen["lambda"]
    cfg = ScoringConfig.from_dict(raw)
    report["mmr_sweep"] = sweep
    report["mmr_lambda"] = chosen["lambda"]
    plot_sweep(sweep, chosen["lambda"])

    # ---- 5. ablation: switch off one component at a time (with MMR, frozen weights) ----
    full = run("hybrid (full)", preset="personalized", diversify=True)
    rows = [{"variant": "full hybrid", **summary(full)}]
    pw = cfg.presets["personalized"]
    for comp in ABLATE:
        w = core.Weights.from_dict({**pw.as_dict(), comp: 0.0})
        r = run(f"-{comp}", weights=w, diversify=True,
                model_tt=None if comp == "tt" else tt)
        rows.append({"variant": f"without {comp}", **summary(r)})
        print(f"  without {comp:10s} -> ndcg {r['ndcg@10']:.4f}")
    r = run("-mmr", preset="personalized", diversify=False)
    rows.append({"variant": "without MMR", **summary(r)})
    report["ablation"] = rows

    # ---- freeze ----
    raw["model_version"] = f"hybrid-{a.version}"
    CONFIG.write_text("# Hybrid scoring configuration (Stage 5). Tuned by scripts/tune_hybrid.py on the VALIDATION split.\n"
                      "# Features are percentile-ranked within the candidate set before weighting.\n"
                      "# The mood preset is hand-set: there is no offline mood data to tune it on.\n"
                      + yaml.safe_dump(raw, sort_keys=False))
    report["frozen_config"] = raw
    report["seconds"] = round(time.perf_counter() - t0)
    (REPORTS_DIR / "eval" / "stage5.json").write_text(json.dumps(report, indent=2, default=float))
    print(json.dumps({"half_life_days": best_hl, "personalized": raw["presets"]["personalized"],
                      "cold_start": raw["presets"]["cold_start"], "mmr_lambda": raw["mmr_lambda"],
                      "full_hybrid_val_ndcg@10": full["ndcg@10"]}, indent=2))


def plot_sweep(sweep, chosen):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    FIG.mkdir(parents=True, exist_ok=True)
    fig, ax = plt.subplots(figsize=(6.5, 4.5))
    ax.plot([s["ild@10"] for s in sweep], [s["ndcg@10"] for s in sweep], marker="o")
    for s in sweep:
        ax.annotate(f"λ={s['lambda']}", (s["ild@10"], s["ndcg@10"]), textcoords="offset points", xytext=(5, 5), fontsize=8,
                    fontweight="bold" if s["lambda"] == chosen else "normal")
    ax.set(xlabel="intra-list diversity @10", ylabel="val NDCG@10", title="MMR trade-off: accuracy vs diversity")
    ax.grid(alpha=0.3)
    fig.tight_layout(); fig.savefig(FIG / "stage5_mmr_sweep.png", dpi=110)


if __name__ == "__main__":
    main()
