"""Hand-computed checks for every ranking metric."""
import numpy as np
import pytest

from cinesense_rec.eval import metrics as M

# User 0: relevant {1, 3}; ranked [1, 2, 3, 4] -> hits at positions 1 and 3.
# User 1: relevant {9};    ranked [5, 6, 7, 8] -> no hits.
RANKED = np.array([[1, 2, 3, 4], [5, 6, 7, 8]])
REL = [np.array([1, 3]), np.array([9])]
HITS = M.hit_matrix(RANKED, REL)


def test_hit_matrix():
    assert HITS.tolist() == [[True, False, True, False], [False] * 4]


def test_recall_precision_hitrate():
    assert M.recall_at_k(HITS, REL, 2).tolist() == [0.5, 0.0]
    assert M.recall_at_k(HITS, REL, 4).tolist() == [1.0, 0.0]
    assert M.precision_at_k(HITS, 4).tolist() == [0.5, 0.0]
    assert M.hitrate_at_k(HITS, 1).tolist() == [1.0, 0.0]


def test_ndcg():
    # DCG = 1/log2(2) + 1/log2(4) = 1.5 ; IDCG = 1 + 1/log2(3)
    expected = 1.5 / (1 + 1 / np.log2(3))
    assert M.ndcg_at_k(HITS, REL, 4) == pytest.approx([expected, 0.0])
    perfect = M.hit_matrix(np.array([[1, 3, 0, 0]]), [np.array([1, 3])])
    assert M.ndcg_at_k(perfect, [np.array([1, 3])], 4)[0] == pytest.approx(1.0)


def test_map_and_mrr():
    # AP = (1/1 + 2/3) / 2
    assert M.map_at_k(HITS, REL, 4) == pytest.approx([(1 + 2 / 3) / 2, 0.0])
    late = M.hit_matrix(np.array([[0, 0, 7]]), [np.array([7])])
    assert M.mrr(late).tolist() == [pytest.approx(1 / 3)]
    assert M.mrr(HITS).tolist() == [1.0, 0.0]


def test_beyond_accuracy():
    assert M.coverage(RANKED, n_items=16, k=4) == 0.5
    is_head = np.zeros(10, bool); is_head[[1, 2]] = True
    assert M.long_tail_share(RANKED, is_head, 4) == pytest.approx(1 - 2 / 8)
    pop_rank = np.arange(10)
    assert M.avg_popularity_rank(RANKED, pop_rank, 4) == pytest.approx(np.arange(1, 9).mean())


def test_intra_list_diversity_and_entropy():
    emb = np.eye(4, dtype=np.float32)
    same = np.tile(np.array([[1, 0, 0, 0]], np.float32), (4, 1))
    assert M.intra_list_diversity(np.array([[0, 1, 2]]), emb, 3) == pytest.approx(1.0)
    assert M.intra_list_diversity(np.array([[0, 1, 2]]), same, 3) == pytest.approx(0.0)
    genres = [[1], [2], [1], [2]]
    assert M.genre_entropy(np.array([[0, 1, 2, 3]]), genres, 4) == pytest.approx(1.0)


def test_bootstrap_ci_contains_mean():
    v = np.random.default_rng(1).random(500)
    lo, hi = M.bootstrap_ci(v)
    assert lo < v.mean() < hi and hi - lo < 0.1
