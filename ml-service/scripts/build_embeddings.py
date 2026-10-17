"""Stage 2: content representation.

    python scripts/build_embeddings.py benchmark            # encoders x templates + TF-IDF
    python scripts/build_embeddings.py fusion  --encoder E --template T
    python scripts/build_embeddings.py build   --encoder E --template T [--version v1]
    python scripts/build_embeddings.py inspect [--version v1]  # NN tables, mood queries, t-SNE
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from cinesense_rec.config import ARTIFACTS_DIR, DATA_DIR, PROCESSED_DIR, REPO_ROOT, REPORTS_DIR  # noqa: E402
from cinesense_rec.data.catalog import catalog_hash  # noqa: E402
from cinesense_rec.features import benchmark as bench  # noqa: E402
from cinesense_rec.features.encoders import ENCODERS, MAX_SEQ_LEN, embed_passages, embed_queries  # noqa: E402
from cinesense_rec.features.lexical import tfidf_matrix  # noqa: E402
from cinesense_rec.features.structured import fuse, structured_matrix  # noqa: E402
from cinesense_rec.features.text import TEMPLATES, render  # noqa: E402
from cinesense_rec.retrieval import topk  # noqa: E402

EMB_CACHE = DATA_DIR / "emb_cache"
CATALOG = PROCESSED_DIR / "catalog.parquet"
KNOWN_TITLES = [
    "movie:603", "movie:27205", "movie:155", "movie:13", "movie:19404", "movie:20453",
    "movie:157336", "movie:496243", "tv:1399", "tv:66732",
]
MOODS = [
    "cozy feel-good comedy", "slow burn psychological thriller", "something to watch with parents",
    "mind-bending science fiction", "gritty indian crime drama",
]


def load_catalog() -> pd.DataFrame:
    return pd.read_parquet(CATALOG)


def cached_embeddings(catalog: pd.DataFrame, encoder: str, template: str) -> np.ndarray:
    tag = f"{encoder}_{template}_{catalog_hash(catalog)}.npy"
    path = EMB_CACHE / tag
    if path.exists():
        return np.load(path)
    t0 = time.perf_counter()
    emb = embed_passages(encoder, render(catalog, template), progress=False)
    EMB_CACHE.mkdir(parents=True, exist_ok=True)
    np.save(path, emb)
    print(f"  encoded {encoder}/{template} in {time.perf_counter() - t0:.0f}s")
    return emb


def cmd_benchmark(encoders: list[str], templates: list[str], tfidf: bool = True) -> None:
    """Results are merged into reports/encoder_benchmark.json keyed by (encoder, template)."""
    catalog = load_catalog()
    queries, relevant = bench.ground_truth(catalog)
    print(f"benchmark queries: {len(queries)} (titles with >= {bench.MIN_RECS} in-catalog TMDB recs)")
    out_path = REPORTS_DIR / "encoder_benchmark.json"
    previous = json.loads(out_path.read_text()) if out_path.exists() else []
    results = []
    for tpl in templates if tfidf else []:
        X, _ = tfidf_matrix(render(catalog, tpl))
        results.append({"encoder": "tfidf", "template": tpl, **bench.evaluate(X, catalog, queries, relevant)})
        print(results[-1])
    for enc in encoders:
        for tpl in templates:
            emb = cached_embeddings(catalog, enc, tpl)
            results.append({"encoder": enc, "template": tpl, **bench.evaluate(emb, catalog, queries, relevant)})
            print(results[-1])
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    done = {(r["encoder"], r["template"]) for r in results}
    merged = [r for r in previous if (r["encoder"], r["template"]) not in done] + results
    out_path.write_text(json.dumps(merged, indent=2))
    df = pd.DataFrame(merged).sort_values("recall@10", ascending=False)
    print(df.to_markdown(index=False))


def cmd_fusion(encoder: str, template: str) -> None:
    catalog = load_catalog()
    queries, relevant = bench.ground_truth(catalog)
    text = cached_embeddings(catalog, encoder, template)
    struct = structured_matrix(catalog)
    rows = []
    for a in (1.0, 0.9, 0.8, 0.7, 0.6):
        rows.append({"a": a, **bench.evaluate(fuse(text, struct, a), catalog, queries, relevant)})
        print(rows[-1])
    (REPORTS_DIR / "fusion_sweep.json").write_text(json.dumps(rows, indent=2))


def cmd_build(encoder: str, template: str, version: str, fusion_a: float) -> None:
    catalog = load_catalog()
    emb = cached_embeddings(catalog, encoder, template)
    if fusion_a < 1.0:
        emb = fuse(emb, structured_matrix(catalog), fusion_a)
        emb /= np.linalg.norm(emb, axis=1, keepdims=True)
    out = ARTIFACTS_DIR / version
    out.mkdir(parents=True, exist_ok=True)
    np.save(out / "content_emb.npy", emb.astype(np.float32))
    index_cols = [
        "key", "media_type", "tmdb_id", "title", "year", "original_language", "overview", "genres",
        "keywords", "runtime", "vote_average", "vote_count", "popularity", "poster_path",
        "available_on", "in_streaming_catalog", "in_eval_universe", "movielens_id", "text_quality",
        "snapshot_date",
    ]
    index = catalog[index_cols].reset_index(drop=True)
    index.insert(0, "row", np.arange(len(index)))
    index.to_parquet(out / "item_index.parquet", index=False)
    spec = ENCODERS[encoder]
    config = {
        "version": version,
        "encoder": encoder, "model_id": spec.model_id,
        "query_prefix": spec.query_prefix, "passage_prefix": spec.passage_prefix,
        "template": template, "max_seq_length": MAX_SEQ_LEN,
        "structured_fusion_a": fusion_a,
        "dim": int(emb.shape[1]), "rows": int(emb.shape[0]), "normalized": True,
        "catalog_hash": catalog_hash(catalog),
        "snapshot_date": str(catalog["snapshot_date"].iloc[0]),
        "content_emb_sha1": hashlib.sha1(emb.astype(np.float32).tobytes()).hexdigest()[:12],
        "built": date.today().isoformat(),
    }
    (out / "config.json").write_text(json.dumps(config, indent=2))
    print(json.dumps(config, indent=2))


def cmd_inspect(version: str) -> None:
    out = ARTIFACTS_DIR / version
    emb = np.load(out / "content_emb.npy")
    index = pd.read_parquet(out / "item_index.parquet")
    config = json.loads((out / "config.json").read_text())
    pos = {k: i for i, k in enumerate(index["key"])}
    lines = [f"# Stage 2 sanity check ({version}: {config['encoder']} / {config['template']})", ""]
    lines.append("## Nearest neighbours")
    for key in KNOWN_TITLES:
        if key not in pos:
            continue
        i = pos[key]
        idx, scores = topk(emb[i], emb, 6)
        nn = [f"{index.at[j, 'title']} ({index.at[j, 'year']}) {s:.2f}" for j, s in zip(idx, scores) if j != i][:5]
        lines.append(f"- **{index.at[i, 'title']}** → " + "; ".join(nn))
    lines += ["", "## Mood queries (streaming catalog only)"]
    stream = index["in_streaming_catalog"].to_numpy()
    if config["structured_fusion_a"] < 1.0:
        lines.append("_(fused embeddings: mood queries use the text block only)_")
    d_text = 384
    q = embed_queries(config["encoder"], MOODS)
    for mood, qv in zip(MOODS, q):
        if config["structured_fusion_a"] < 1.0:
            qv = np.concatenate([qv, np.zeros(emb.shape[1] - d_text, np.float32)])
        idx, _ = topk(qv, emb, 6, mask=stream)
        lines.append(f"- *{mood}* → " + "; ".join(f"{index.at[j, 'title']} ({index.at[j, 'year']})" for j in idx))
    text = "\n".join(lines)
    (REPO_ROOT / "docs" / "stage2_sanity.md").write_text(text + "\n", encoding="utf-8")
    print(text)

    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from sklearn.manifold import TSNE

    rng = np.random.default_rng(0)
    sample = rng.choice(np.flatnonzero(stream), size=min(4000, int(stream.sum())), replace=False)
    xy = TSNE(n_components=2, init="pca", random_state=0, perplexity=30).fit_transform(emb[sample])
    primary = index.loc[sample, "genres"].map(lambda g: g[0] if len(g) else "None")
    top = primary.value_counts().head(10).index
    fig, ax = plt.subplots(figsize=(10, 8))
    for g in top:
        m = (primary == g).to_numpy()
        ax.scatter(xy[m, 0], xy[m, 1], s=4, label=g, alpha=0.7)
    ax.legend(markerscale=4, fontsize=8)
    ax.set_title(f"t-SNE of content embeddings ({config['encoder']}/{config['template']}), by primary genre")
    fig.tight_layout()
    fig.savefig(REPO_ROOT / "docs" / "figures" / "stage2_tsne.png", dpi=110)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("command", choices=["benchmark", "fusion", "build", "inspect"])
    p.add_argument("--encoders", nargs="+", default=list(ENCODERS))
    p.add_argument("--templates", nargs="+", default=list(TEMPLATES))
    p.add_argument("--encoder", default="minilm")
    p.add_argument("--template", default="T2")
    p.add_argument("--fusion-a", type=float, default=1.0)
    p.add_argument("--version", default="v1")
    p.add_argument("--no-tfidf", action="store_true")
    a = p.parse_args()
    if a.command == "benchmark":
        cmd_benchmark(a.encoders, a.templates, tfidf=not a.no_tfidf)
    elif a.command == "fusion":
        cmd_fusion(a.encoder, a.template)
    elif a.command == "build":
        cmd_build(a.encoder, a.template, a.version, a.fusion_a)
    else:
        cmd_inspect(a.version)


if __name__ == "__main__":
    main()
