"""Load an exported two-tower model for inference over the full catalog."""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import torch

from cinesense_rec.models.two_tower import TTConfig, TwoTowerNet, history_weights


class TwoTowerRuntime:
    def __init__(self, model_dir: Path, content_emb: np.ndarray):
        cfg = json.loads((model_dir / "two_tower_config.json").read_text())
        fields = TTConfig.__dataclass_fields__
        self.cfg = TTConfig(**{k: v for k, v in cfg.items() if k in fields})
        self.n_id_items = int(cfg["n_id_items"])
        self.item_emb = np.load(model_dir / "item_tower_emb.npy")
        self.id_of_row = np.load(model_dir / "id_of_row.npy")
        content = torch.from_numpy(np.ascontiguousarray(content_emb[:, : cfg["content_dim"]]))
        self.net = TwoTowerNet(content, self.n_id_items, self.cfg)
        state = torch.load(model_dir / "two_tower.pt", map_location="cpu", weights_only=True)
        self.net.load_state_dict({**state, "content": content})
        self.net.eval()

    @torch.no_grad()
    def user_vector(self, rows: np.ndarray, ratings_ml: np.ndarray, ts: np.ndarray) -> np.ndarray | None:
        """rows: catalog rows of positive history items; ratings on the 0.5-5 scale."""
        if len(rows) == 0:
            return None
        keep = slice(-self.cfg.hist_max * 4, None)
        rows, ratings_ml, ts = rows[keep], ratings_ml[keep], ts[keep]
        w = history_weights(ratings_ml, ts, self.cfg.recency_half_life_days)
        r = torch.from_numpy(rows.astype(np.int64))[None]
        ids = torch.from_numpy(self.id_of_row[rows].astype(np.int64))[None]
        return self.net.user_vec(r, ids, torch.from_numpy(w)[None])[0].numpy()

    @torch.no_grad()
    def user_vectors(self, batch: list[tuple[np.ndarray, np.ndarray, np.ndarray]]) -> np.ndarray:
        """Batched version for offline evaluation."""
        L = max(1, max(min(len(r), self.cfg.hist_max * 4) for r, _, _ in batch))
        B = len(batch)
        rows = np.zeros((B, L), np.int64)
        ids = np.full((B, L), self.n_id_items, np.int64)
        w = np.zeros((B, L), np.float32)
        for b, (r, rt, ts) in enumerate(batch):
            r, rt, ts = r[-L:], rt[-L:], ts[-L:]
            n = len(r)
            if n == 0:
                continue
            rows[b, :n] = r
            ids[b, :n] = self.id_of_row[r]
            w[b, :n] = history_weights(rt, ts, self.cfg.recency_half_life_days)
        return self.net.user_vec(torch.from_numpy(rows), torch.from_numpy(ids), torch.from_numpy(w)).numpy()
