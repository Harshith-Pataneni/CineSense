"""Catalog EDA: distributions + the two numbers Stage 5 needs (C and m).

    python scripts/eda.py

Writes reports/eda.json and docs/figures/eda_*.png.
C = mean vote_average over streaming titles with at least one vote.
m = 80th percentile of vote_count over the same titles (Bayesian-average prior weight).
"""
from __future__ import annotations

import json
import sys
from collections import Counter
from itertools import combinations
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cinesense_rec.config import PROCESSED_DIR, REPO_ROOT, REPORTS_DIR  # noqa: E402

M_PERCENTILE = 80
FIG_DIR = REPO_ROOT / "docs" / "figures"


def main() -> None:
    df = pd.read_parquet(PROCESSED_DIR / "catalog.parquet")
    stream = df[df["in_streaming_catalog"]]
    voted = stream[stream["vote_count"] > 0]
    C = float(voted["vote_average"].mean())
    m = float(np.percentile(voted["vote_count"], M_PERCENTILE))

    genre_pairs = Counter()
    for gs in stream["genres"]:
        genre_pairs.update(combinations(sorted(gs), 2))
    ov_words = stream["overview"].str.split().str.len().fillna(0)

    report = {
        "streaming_titles": len(stream),
        "voted_titles": len(voted),
        "C_global_mean_rating": round(C, 4),
        "m_vote_threshold": round(m, 1),
        "m_percentile": M_PERCENTILE,
        "vote_count_quantiles": {q: float(voted["vote_count"].quantile(q / 100)) for q in (25, 50, 75, 90, 99)},
        "zero_vote_titles": int((stream["vote_count"] == 0).sum()),
        "overview_words_median": float(ov_words.median()),
        "empty_overview_share": round(float((ov_words == 0).mean()), 4),
        "top_genre_pairs": {f"{a} + {b}": n for (a, b), n in genre_pairs.most_common(10)},
        "language_share_top10": (stream["original_language"].value_counts(normalize=True).head(10).round(4).to_dict()),
    }
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    (REPORTS_DIR / "eda.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))

    FIG_DIR.mkdir(parents=True, exist_ok=True)
    fig, ax = plt.subplots(2, 2, figsize=(11, 8))
    ax[0, 0].hist(np.log10(voted["vote_count"]), bins=50)
    ax[0, 0].axvline(np.log10(m), color="k", ls="--", label=f"m = {m:.0f} (p{M_PERCENTILE})")
    ax[0, 0].set(title="vote_count (log10)", xlabel="log10 votes"); ax[0, 0].legend()
    ax[0, 1].hist(voted["vote_average"], bins=40)
    ax[0, 1].axvline(C, color="k", ls="--", label=f"C = {C:.2f}")
    ax[0, 1].set(title="vote_average (titles with votes)"); ax[0, 1].legend()
    ax[1, 0].hist(np.log1p(stream["popularity"]), bins=50)
    ax[1, 0].set(title="popularity (log1p) — heavy tail")
    stream["original_language"].value_counts().head(12).plot.barh(ax=ax[1, 1])
    ax[1, 1].invert_yaxis(); ax[1, 1].set(title="original_language (top 12)")
    fig.tight_layout()
    fig.savefig(FIG_DIR / "eda_distributions.png", dpi=110)
    print(f"figures -> {FIG_DIR}")


if __name__ == "__main__":
    main()
