"""Stage 4: MF-BPR baseline + history-pooled two-tower, cold-start analyses, export.

    python scripts/train_two_tower.py [--quick] [--version v1]

All tuning uses the validation split only. Writes:
  reports/eval/stage4.json, docs/figures/stage4_*.png, artifacts/<version>/model/*
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from dataclasses import asdict
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from cinesense_rec.config import ARTIFACTS_DIR, REPO_ROOT, REPORTS_DIR  # noqa: E402
from cinesense_rec.eval import harness, metrics as M  # noqa: E402
from cinesense_rec.eval.run import eval_universe_keys  # noqa: E402
from cinesense_rec.eval.split import load_eval_data  # noqa: E402
from cinesense_rec.models.baselines import ContentProfileRec, ItemKNNRec, PopularityRec  # noqa: E402
from cinesense_rec.models.mf_bpr import MFBPR  # noqa: E402
from cinesense_rec.models.two_tower import TTConfig, TwoTower  # noqa: E402

FIG = REPO_ROOT / "docs" / "figures"
OUT = REPORTS_DIR / "eval"
COLD_ITEM_MAX = 5
HIST_LENGTHS = (1, 3, 5, 10, 20)
SEARCH_SPACE = [
    {},                                                  # defaults
    {"tau": 0.05},
    {"tau": 0.1},
    {"id_dropout": 0.25},
    {"id_dropout": 0.5},
    {"hidden": 512, "out_dim": 128},
    {"lr": 1e-3, "steps_per_epoch": 500},
    {"logq": False},
]


def brief(res: dict) -> dict:
    keep = ["model", "users", "ndcg@10", "ndcg@10_ci95", "recall@10", "recall@50", "coverage@10", "ild@10"]
    return {k: res[k] for k in keep if k in res}


def cold_item_recall(model, data, items, users, k=50) -> dict:
    """Recall@k restricted to val targets that are cold items (< COLD_ITEM_MAX train positives)."""
    harness.prepare(data)
    ranked = harness.rank_users(model, data, "val", k, users)
    cold = items.train_pop < COLD_ITEM_MAX
    rel = [data.val[u][cold[data.val[u]]] for u in users]
    has = np.array([len(r) > 0 for r in rel])
    if not has.any():
        return {"users_with_cold_targets": 0}
    hits = M.hit_matrix(ranked[has], [r for r, h in zip(rel, has) if h])
    return {"users_with_cold_targets": int(has.sum()),
            f"cold_recall@{k}": float(M.recall_at_k(hits, [r for r, h in zip(rel, has) if h], k).mean())}


def strict_cold_items(data, items, cfg: TTConfig, mf_epochs: int, users, frac=0.05, seed=0) -> dict:
    """Item cold start, simulated: hide a seeded `frac` of items from every training
    history, retrain MF-BPR and the two-tower without them, and measure recall@50 on
    validation targets that are hidden items. MF has never seen them (random vectors);
    the two-tower can only reach them through the content path."""
    import dataclasses
    rng = np.random.default_rng(seed)
    n = len(data.item_keys)
    hidden = np.zeros(n, bool)
    hidden[rng.choice(n, int(frac * n), replace=False)] = True
    train2 = [h[~hidden[h["idx"].to_numpy()]].reset_index(drop=True) for h in data.train]
    data2 = dataclasses.replace(data, train=train2)
    harness.prepare(data2)
    # Item statistics must come from the filtered histories too, or popularity leaks.
    pop = np.zeros(n, np.int64)
    for h in train2:
        np.add.at(pop, h["idx"].to_numpy(), 1)
    order = np.argsort(-pop, kind="stable")
    pop_rank = np.empty_like(order)
    pop_rank[order] = np.arange(n)
    items = dataclasses.replace(items, train_pop=pop, pop_rank=pop_rank, is_head=pop_rank < int(np.ceil(0.2 * n)))
    out = {"hidden_items": int(hidden.sum())}
    rel = [data.val[u][hidden[data.val[u]]] for u in users]
    has = np.array([len(r) > 0 for r in rel])
    out["users_with_hidden_targets"] = int(has.sum())
    models = {
        "MF-BPR": MFBPR(max_epochs=mf_epochs, eval_users=len(users), verbose=False).fit(data2, items),
        "two-tower": TwoTower(cfg, verbose=False).fit(data2, items),
        "content profile": ContentProfileRec().fit(data2, items),
        "item-kNN": ItemKNNRec().fit(data2, items),
        "popularity": PopularityRec().fit(data2, items),
    }
    for name, m in models.items():
        ranked = harness.rank_users(m, data2, "val", 50, users[has])
        r = [x for x, h in zip(rel, has) if h]
        out[name] = float(M.recall_at_k(M.hit_matrix(ranked, r), r, 50).mean())
    return out


def cold_user_curve(models: dict, data, items, max_users: int) -> dict:
    curve = {name: {} for name in models}
    for n in HIST_LENGTHS:
        trunc = (lambda h, n=n: h.iloc[-n:])
        for name, model in models.items():
            r = harness.evaluate(model, data, items, "val", max_users=max_users, history_fn=trunc)
            curve[name][n] = r["ndcg@10"]
        print(f"  history={n:2d}: " + "  ".join(f"{k}={v[n]:.4f}" for k, v in curve.items()))
    return curve


def plot_curve(curve: dict, path: Path) -> None:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, ax = plt.subplots(figsize=(7, 4.5))
    for name, pts in curve.items():
        xs = sorted(pts)
        ax.plot(xs, [pts[x] for x in xs], marker="o", label=name)
    ax.set(xscale="log", xlabel="history length (most recent positives)", ylabel="val NDCG@10",
           title="Cold users: quality vs history length")
    ax.set_xticks(HIST_LENGTHS, [str(x) for x in HIST_LENGTHS])
    ax.legend(); ax.grid(alpha=0.3)
    fig.tight_layout(); fig.savefig(path, dpi=110)


def plot_cold_items(rows: dict, path: Path) -> None:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, ax = plt.subplots(figsize=(6, 4))
    names = list(rows)
    ax.bar(names, [rows[n].get("cold_recall@50", 0) for n in names])
    ax.set(ylabel="val Recall@50 on hidden items", title="Item cold start: 5% of items hidden from training")
    fig.tight_layout(); fig.savefig(path, dpi=110)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--version", default="v1")
    p.add_argument("--quick", action="store_true", help="tiny budget smoke run")
    p.add_argument("--eval-users", type=int, default=5000)
    a = p.parse_args()
    t_start = time.perf_counter()
    FIG.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)

    data = load_eval_data(eval_universe_keys(a.version))
    items = harness.load_item_info(data, a.version)
    eu = a.eval_users
    report: dict = {"split_hash": data.split_hash, "eval_users": eu}

    # ---- 4a: MF-BPR (baseline B6) ----
    print("[4a] MF-BPR")
    mf = MFBPR(max_epochs=3 if a.quick else 40, eval_users=eu).fit(data, items)
    report["mf_bpr"] = {"val": brief(harness.evaluate(mf, data, items, "val", max_users=eu)), "history": mf.history}

    # ---- 4b: two-tower, small hyperparameter search on val ----
    print("[4b] two-tower search")
    space = SEARCH_SPACE[:2] if a.quick else SEARCH_SPACE
    trials = []
    best = None
    for overrides in space:
        cfg = TTConfig(**{**asdict(TTConfig()), **overrides, "eval_users": eu,
                          **({"max_epochs": 2, "steps_per_epoch": 30} if a.quick else {})})
        t0 = time.perf_counter()
        tt = TwoTower(cfg).fit(data, items)
        trial = {"overrides": overrides, "best_val_ndcg@10": tt.best_val, "epochs": len(tt.history),
                 "seconds": round(time.perf_counter() - t0)}
        trials.append(trial)
        print(f"  {overrides or 'defaults'} -> val ndcg@10 {tt.best_val:.4f} ({trial['seconds']}s)")
        if best is None or tt.best_val > best.best_val:
            best = tt
    report["two_tower_search"] = trials
    report["two_tower"] = {"config": asdict(best.cfg), "val": brief(harness.evaluate(best, data, items, "val", max_users=eu)),
                           "history": best.history}

    # ---- baselines on the same users for the gate comparison ----
    pop = PopularityRec().fit(data, items)
    content = ContentProfileRec().fit(data, items)
    knn = ItemKNNRec().fit(data, items)
    report["baselines_val"] = {m.name: brief(harness.evaluate(m, data, items, "val", max_users=eu)) for m in (pop, content, knn)}

    # ---- analyses ----
    print("[4b] cold items")
    users = np.array([u for u in range(len(data.users)) if len(data.val[u])])
    users = np.sort(np.random.default_rng(0).choice(users, min(eu, len(users)), replace=False))
    cold = {"MF-BPR": cold_item_recall(mf, data, items, users), "two-tower": cold_item_recall(best, data, items, users),
            "content profile": cold_item_recall(content, data, items, users),
            "item-kNN": cold_item_recall(knn, data, items, users)}
    report["cold_items_lt5"] = cold
    print("  natural cold items (< 5 train positives): " + json.dumps(cold))
    strict = strict_cold_items(data, items, best.cfg, 3 if a.quick else 15, users)
    report["cold_items_strict"] = strict
    plot_cold_items({k: {"cold_recall@50": v} for k, v in strict.items() if isinstance(v, float)}, FIG / "stage4_cold_items.png")
    print("  strict cold items (hidden from training): " + json.dumps(strict))

    print("[4b] cold users")
    curve = cold_user_curve({"two-tower": best, "content profile": content, "item-kNN": knn, "popularity": pop},
                            data, items, max_users=min(eu, 3000))
    report["cold_user_curve"] = curve
    plot_curve(curve, FIG / "stage4_cold_users.png")

    # ---- export (whole catalog, aligned to the Stage 2 row order) ----
    art = ARTIFACTS_DIR / a.version
    full = np.load(art / "content_emb.npy")
    cfg = best.export(art / "model", full, items.extra["artifact_rows"])
    report["export"] = {"dir": str(art / "model"), "n_items": int(full.shape[0]), "best_val_ndcg@10": cfg["best_val_ndcg@10"]}
    report["seconds"] = round(time.perf_counter() - t_start)
    (OUT / "stage4.json").write_text(json.dumps(report, indent=2, default=float))
    best_base = max(v["ndcg@10"] for v in report["baselines_val"].values())
    print(json.dumps({"mf_bpr": report["mf_bpr"]["val"]["ndcg@10"], "two_tower": report["two_tower"]["val"]["ndcg@10"],
                      "best_baseline": best_base, "gate_two_tower_beats_baselines": report["two_tower"]["val"]["ndcg@10"] >= best_base,
                      "gate_cold_items": strict["two-tower"] > strict["MF-BPR"]}, indent=2))


if __name__ == "__main__":
    main()
