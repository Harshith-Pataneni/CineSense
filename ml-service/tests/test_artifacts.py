"""Stage 2 artifact integrity (skipped when artifacts are absent, e.g. in CI)."""
import json
import os

import numpy as np
import pandas as pd
import pytest

from cinesense_rec.config import ARTIFACTS_DIR

ART = ARTIFACTS_DIR / os.environ.get("ARTIFACT_VERSION", "v1")
pytestmark = pytest.mark.skipif(not (ART / "content_emb.npy").exists(), reason="artifacts not built")


@pytest.fixture(scope="module")
def art():
    return np.load(ART / "content_emb.npy"), pd.read_parquet(ART / "item_index.parquet"), json.loads((ART / "config.json").read_text())


def test_rows_align_with_index(art):
    E, idx, cfg = art
    assert E.shape[0] == len(idx) == cfg["rows"]
    assert E.shape[1] == cfg["dim"]
    assert (idx["row"].to_numpy() == np.arange(len(idx))).all()
    assert idx["key"].is_unique


def test_no_nan_and_unit_norm(art):
    E, _, _ = art
    assert np.isfinite(E).all()
    assert np.allclose(np.linalg.norm(E, axis=1), 1.0, atol=1e-3)
    assert E.dtype == np.float32


def test_query_projection_matches_item_space(art):
    """A title's own text, projected as a query, must land closest to that title
    (lexical half identical; dense half differs only by the bge query instruction)."""
    import joblib

    from cinesense_rec.features.encoders import embed_queries
    from cinesense_rec.features.text import render
    from cinesense_rec.scoring.engine import project_query
    E, idx, cfg = art
    lm = joblib.load(ART / "lexical.joblib") if cfg.get("lexical_a", 1.0) < 1.0 else None
    from cinesense_rec.config import PROCESSED_DIR
    cat = pd.read_parquet(PROCESSED_DIR / "catalog.parquet").set_index("key")
    hits = 0
    keys = ["movie:603", "tv:1399", "movie:155", "movie:19404", "tv:1396"]
    for key in keys:
        text = render(cat.loc[[key]].reset_index(), cfg["template"])[0]
        q = project_query(embed_queries(cfg["encoder"], [text])[0], text, cfg, lm, E.shape[1])
        top = np.argsort(-(E @ q))[:5]
        hits += idx.loc[top, "key"].eq(key).any()
    assert hits >= 4
