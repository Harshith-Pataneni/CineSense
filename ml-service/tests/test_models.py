"""Smoke tests for the learned models on the synthetic split (tiny configs)."""
import numpy as np
import pandas as pd

from cinesense_rec.eval import harness
from cinesense_rec.models.mf_bpr import MFBPR
from cinesense_rec.models.two_tower import TwoTower, history_weights


def test_history_weights_prefer_strong_and_recent():
    w = history_weights(np.array([5.0, 4.0, 5.0]), np.array([0, 0, 730 * 86400]), half_life_days=730)
    assert w[2] > w[0] > w[1]
    assert np.isclose(w[0] / w[2], 0.5)  # one half-life older -> half the weight


def test_mf_bpr_trains_and_scores(data):
    _, d, items = data
    m = MFBPR(dim=8, batch=256, max_epochs=2, eval_users=None, verbose=False).fit(d, items)
    s = m.score_histories([d.train[0]], users=np.array([0]))
    assert s.shape == (1, 60) and np.isfinite(s).all()


def test_two_tower_trains_and_is_inductive(data):
    _, d, items = data
    tt = TwoTower(out_dim=8, id_dim=8, hidden=16, batch=16, steps_per_epoch=5, max_epochs=2,
                  hist_min=2, hist_max=10, eval_users=None, verbose=False).fit(d, items)
    # Inductive: a brand-new history (never seen in training) still gets scores.
    new_user = pd.DataFrame({"idx": [1, 2, 3], "rating": [5.0, 4.0, 4.5], "timestamp": [1, 2, 3]})
    s = tt.score_histories([new_user])
    assert s.shape == (1, 60) and np.isfinite(s).all()
    rec = tt.recommend(new_user, k=5)
    assert not set(rec) & {1, 2, 3}
    res = harness.evaluate(tt, d, items, "val")
    assert 0.0 <= res["ndcg@10"] <= 1.0
