"""Stage 4b: history-pooled two-tower model (inductive).

Item tower:  [frozen content emb (384) ; learned ID emb (d_id)] -> MLP -> 64-d, L2-norm.
             ID dropout during training forces the content path to stand alone, so
             items with no MovieLens history (all TV, new releases) still get good vectors.
User tower:  weighted mean of the *item-tower inputs* of the user's history items
             (weights = rating strength x recency), -> MLP -> 64-d, L2-norm.
             No user ID anywhere, so it works for any app user from their history alone.
Training:    sample (partial history, held-out target) pairs from train positives,
             in-batch negatives with InfoNCE: logits = U @ I.T / tau, the diagonal is correct.
             Optional logQ correction subtracts log(item frequency) from the logits so
             popular items are not over-penalised just for appearing as negatives often.
"""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
import pandas as pd
import torch
import torch.nn as nn
import torch.nn.functional as F

from cinesense_rec.eval import harness
from cinesense_rec.eval.harness import ItemInfo, Recommender
from cinesense_rec.eval.split import EvalData

SECONDS_PER_DAY = 86_400.0


@dataclass
class TTConfig:
    out_dim: int = 64
    id_dim: int = 64
    hidden: int = 256
    dropout: float = 0.1
    id_dropout: float = 0.4
    tau: float = 0.07
    lr: float = 2e-3
    weight_decay: float = 1e-5
    batch: int = 1024
    hist_min: int = 5
    hist_max: int = 50
    steps_per_epoch: int = 300
    max_epochs: int = 30
    patience: int = 4
    logq: bool = True
    recency_half_life_days: float = 730.0
    eval_users: int = 5000
    seed: int = 0


def history_weights(ratings: np.ndarray, timestamps: np.ndarray, half_life_days: float) -> np.ndarray:
    """Pooling weights: rating strength (rating - 3, positives are >= 4 so weights in [1, 2])
    times exponential recency decay relative to the user's most recent event.
    Ratings are on the MovieLens 0.5-5 scale; callers convert app ratings (1-10) by / 2."""
    r = ratings.astype(np.float32)
    w_r = np.clip(r - 3.0, 0.25, 2.0)
    if len(timestamps):
        age_days = (timestamps.max() - timestamps).astype(np.float32) / SECONDS_PER_DAY
        w_t = np.power(0.5, age_days / half_life_days)
    else:
        w_t = np.ones_like(r)
    return (w_r * w_t).astype(np.float32)


class TwoTowerNet(nn.Module):
    def __init__(self, content: torch.Tensor, n_id_items: int, cfg: TTConfig):
        super().__init__()
        self.register_buffer("content", content)  # frozen [N_all, 384]
        self.id_emb = nn.Embedding(n_id_items + 1, cfg.id_dim, padding_idx=n_id_items)  # last = "no id"
        nn.init.normal_(self.id_emb.weight, std=0.02)
        with torch.no_grad():
            self.id_emb.weight[n_id_items].zero_()
        d_in = content.shape[1] + cfg.id_dim
        self.no_id = n_id_items
        self.item_mlp = nn.Sequential(nn.Linear(d_in, cfg.hidden), nn.ReLU(), nn.Dropout(cfg.dropout),
                                      nn.Linear(cfg.hidden, cfg.out_dim))
        self.user_mlp = nn.Sequential(nn.Linear(d_in, cfg.hidden), nn.ReLU(), nn.Dropout(cfg.dropout),
                                      nn.Linear(cfg.hidden, cfg.out_dim))
        self.id_dropout = cfg.id_dropout

    def item_inputs(self, rows: torch.Tensor, id_idx: torch.Tensor) -> torch.Tensor:
        ids = self.id_emb(id_idx)
        if self.training and self.id_dropout > 0:
            keep = (torch.rand(ids.shape[:-1], device=ids.device) >= self.id_dropout).unsqueeze(-1)
            ids = ids * keep
        return torch.cat([self.content[rows], ids], dim=-1)

    def item_vec(self, rows, id_idx):
        return F.normalize(self.item_mlp(self.item_inputs(rows, id_idx)), dim=-1)

    def user_vec(self, h_rows, h_ids, h_w):
        """h_*: [B, L] padded; h_w = 0 on padding."""
        x = self.item_inputs(h_rows, h_ids)  # [B, L, d_in]
        w = h_w / h_w.sum(1, keepdim=True).clamp_min(1e-9)
        pooled = (x * w.unsqueeze(-1)).sum(1)
        return F.normalize(self.user_mlp(pooled), dim=-1)


class TwoTower(Recommender):
    name = "two_tower"

    def __init__(self, cfg: TTConfig | None = None, verbose: bool = True, **overrides):
        self.cfg = cfg or TTConfig(**overrides)
        self.verbose = verbose
        self.history: list[dict] = []

    # ---- data plumbing ----
    def _pad(self, hists: list[tuple[np.ndarray, np.ndarray]]):
        """hists: list of (eval-universe idx array, weight array) -> padded tensors."""
        L = max(1, max(len(i) for i, _ in hists))
        B = len(hists)
        rows = np.zeros((B, L), np.int64)
        ids = np.full((B, L), self.n_items, np.int64)
        w = np.zeros((B, L), np.float32)
        for b, (idx, wt) in enumerate(hists):
            n = len(idx)
            rows[b, :n] = self.eval_rows[idx]
            ids[b, :n] = idx
            w[b, :n] = wt
        return torch.from_numpy(rows), torch.from_numpy(ids), torch.from_numpy(w)

    def fit(self, data: EvalData, items: ItemInfo):
        cfg = self.cfg
        torch.manual_seed(cfg.seed)
        rng = np.random.default_rng(cfg.seed)
        self.n_items = len(data.item_keys)
        # Content matrix over the eval universe (training only needs these rows).
        self.content = torch.from_numpy(np.ascontiguousarray(items.content_emb))
        self.eval_rows = np.arange(self.n_items)
        self.net = TwoTowerNet(self.content, self.n_items, cfg)
        opt = torch.optim.AdamW(self.net.parameters(), lr=cfg.lr, weight_decay=cfg.weight_decay)

        users = [u for u, h in enumerate(data.train) if len(h) >= cfg.hist_min + 1]
        H_idx = [h["idx"].to_numpy() for h in data.train]
        H_w = [history_weights(h["rating"].to_numpy(), h["timestamp"].to_numpy(), cfg.recency_half_life_days)
               for h in data.train]
        freq = np.bincount(np.concatenate(H_idx), minlength=self.n_items).astype(np.float64) + 1.0
        log_q = torch.from_numpy(np.log(freq / freq.sum()).astype(np.float32))

        best, best_state, bad = -1.0, None, 0
        for epoch in range(cfg.max_epochs):
            self.net.train()
            total = 0.0
            for _ in range(cfg.steps_per_epoch):
                batch_users = rng.choice(users, cfg.batch, replace=False)
                hists, targets = [], np.empty(cfg.batch, np.int64)
                for b, u in enumerate(batch_users):
                    idx, w = H_idx[u], H_w[u]
                    perm = rng.permutation(len(idx))
                    t = perm[0]  # held-out target, never in the sampled history
                    size = int(rng.integers(cfg.hist_min, min(cfg.hist_max, len(idx) - 1) + 1))
                    hsel = perm[1:1 + size]
                    hists.append((idx[hsel], w[hsel]))
                    targets[b] = idx[t]
                rows, ids, w = self._pad(hists)
                U = self.net.user_vec(rows, ids, w)
                tgt = torch.from_numpy(targets)
                I = self.net.item_vec(tgt, tgt)
                logits = U @ I.T / cfg.tau
                if cfg.logq:
                    logits = logits - log_q[tgt].unsqueeze(0)
                # False negatives: the same item appearing as another row's target.
                same = tgt.unsqueeze(0) == tgt.unsqueeze(1)
                logits = logits.masked_fill(same & ~torch.eye(len(tgt), dtype=torch.bool), float("-inf"))
                loss = F.cross_entropy(logits, torch.arange(len(tgt)))
                opt.zero_grad(); loss.backward(); opt.step()
                total += loss.item()
            self._cache = None
            score = harness.evaluate(self, data, items, "val", max_users=cfg.eval_users)["ndcg@10"]
            self.history.append({"epoch": epoch, "loss": total / cfg.steps_per_epoch, "val_ndcg@10": score})
            if self.verbose:
                print(f"  [two-tower] epoch {epoch:2d} loss {total / cfg.steps_per_epoch:.4f} "
                      f"(log B = {np.log(cfg.batch):.2f}) val ndcg@10 {score:.4f}")
            if score > best:
                best, bad = score, 0
                best_state = {k: v.detach().clone() for k, v in self.net.state_dict().items()}
            else:
                bad += 1
                if bad >= cfg.patience:
                    break
        self.net.load_state_dict(best_state)
        self.best_val = best
        self._cache = None
        return self

    # ---- inference ----
    @torch.no_grad()
    def item_matrix(self) -> torch.Tensor:
        if getattr(self, "_cache", None) is None:
            self.net.eval()
            idx = torch.arange(self.n_items)
            self._cache = torch.cat([self.net.item_vec(idx[s:s + 4096], idx[s:s + 4096])
                                     for s in range(0, self.n_items, 4096)])
        return self._cache

    @torch.no_grad()
    def user_vectors(self, histories: list[pd.DataFrame]) -> torch.Tensor:
        self.net.eval()
        hists = []
        for h in histories:
            h = h.iloc[-self.cfg.hist_max * 4:]  # most recent items dominate anyway
            hists.append((h["idx"].to_numpy(), history_weights(
                h["rating"].to_numpy(), h["timestamp"].to_numpy(), self.cfg.recency_half_life_days)))
        rows, ids, w = self._pad(hists)
        return self.net.user_vec(rows, ids, w)

    def score_histories(self, histories, users=None):
        return (self.user_vectors(histories) @ self.item_matrix().T).numpy()

    # ---- export for serving ----
    @torch.no_grad()
    def export(self, out_dir: Path, full_content: np.ndarray, eval_artifact_rows: np.ndarray) -> dict:
        """Item vectors for every catalog row (ID path only for eval-universe items),
        user-tower weights, and the config needed to rebuild the user tower."""
        out_dir.mkdir(parents=True, exist_ok=True)
        self.net.eval()
        n_all = full_content.shape[0]
        id_of_row = np.full(n_all, self.n_items, np.int64)
        id_of_row[eval_artifact_rows] = np.arange(self.n_items)
        content_all = torch.from_numpy(np.ascontiguousarray(full_content))
        net = TwoTowerNet(content_all, self.n_items, self.cfg)
        sd = {k: v for k, v in self.net.state_dict().items() if k != "content"}
        net.load_state_dict({**sd, "content": content_all})
        net.eval()
        rows = torch.arange(n_all)
        ids = torch.from_numpy(id_of_row)
        vecs = torch.cat([net.item_vec(rows[s:s + 4096], ids[s:s + 4096]) for s in range(0, n_all, 4096)])
        np.save(out_dir / "item_tower_emb.npy", vecs.numpy().astype(np.float32))
        np.save(out_dir / "id_of_row.npy", id_of_row)
        state = {k: v for k, v in net.state_dict().items() if k != "content"}
        torch.save(state, out_dir / "two_tower.pt")
        cfg = {**asdict(self.cfg), "n_id_items": self.n_items, "content_dim": int(full_content.shape[1]),
               "best_val_ndcg@10": self.best_val, "history": self.history}
        (out_dir / "two_tower_config.json").write_text(json.dumps(cfg, indent=2))
        return cfg
