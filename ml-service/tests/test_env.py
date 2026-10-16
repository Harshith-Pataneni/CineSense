"""Smoke test: the environment installs and core libraries work together."""
import numpy as np
import torch


def test_torch_numpy_roundtrip():
    x = np.random.default_rng(0).standard_normal((4, 3)).astype(np.float32)
    t = torch.from_numpy(x)
    assert torch.allclose(t * 2, torch.from_numpy(x * 2))


def test_cosine_on_normalized_vectors_equals_dot():
    v = torch.nn.functional.normalize(torch.randn(5, 8), dim=1)
    cos = torch.nn.functional.cosine_similarity(v[:1], v, dim=1)
    assert torch.allclose(cos, v @ v[0], atol=1e-6)
