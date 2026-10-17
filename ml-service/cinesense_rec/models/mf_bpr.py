"""Stage 4a: matrix factorization with the BPR pairwise loss (baseline B6).

score(u, i) = <p_u, q_i>. For a (user, positive, negative) triple BPR maximises
log sigmoid(score(u, pos) - score(u, neg)), i.e. "rank the positive above a
random item". Transductive: only users seen in training have a row in P, which
is why it cannot serve app users (Stage 4b fixes that).
"""
from __future__ import annotations

import numpy as np
import torch
import torch.nn.functional as F

from cinesense_rec.eval import harness
from cinesense_rec.eval.harness import ItemInfo, Recommender
from cinesense_rec.eval.split import EvalData


class MFBPR(Recommender):
    name = "B6_mf_bpr"

    def __init__(self, dim=64, lr=1e-3, l2=1e-5, batch=4096, max_epochs=40, patience=3,
                 eval_users=5000, seed=0, verbose=True):
        self.dim, self.lr, self.l2, self.batch = dim, lr, l2, batch
        self.max_epochs, self.patience, self.eval_users = max_epochs, patience, eval_users
        self.seed, self.verbose = seed, verbose
        self.history: list[dict] = []

    def fit(self, data: EvalData, items: ItemInfo):
        torch.manual_seed(self.seed)
        rng = np.random.default_rng(self.seed)
        n_users, n_items = len(data.train), len(data.item_keys)
        users = np.concatenate([np.full(len(h), u) for u, h in enumerate(data.train)])
        pos = np.concatenate([h["idx"].to_numpy() for h in data.train])
        known = np.unique(users.astype(np.int64) * n_items + pos)  # sorted pair codes

        self.P = torch.nn.Embedding(n_users, self.dim)
        self.Q = torch.nn.Embedding(n_items, self.dim)
        for e in (self.P, self.Q):
            torch.nn.init.normal_(e.weight, std=0.05)
        opt = torch.optim.Adam([self.P.weight, self.Q.weight], lr=self.lr)

        best, best_state, bad = -1.0, None, 0
        for epoch in range(self.max_epochs):
            order = rng.permutation(len(users))
            neg = rng.integers(0, n_items, len(users))
            # Rejection sampling: redraw negatives that are actually known positives.
            for _ in range(5):
                clash = np.isin(users.astype(np.int64) * n_items + neg, known, assume_unique=False)
                if not clash.any():
                    break
                neg[clash] = rng.integers(0, n_items, int(clash.sum()))
            total = 0.0
            for start in range(0, len(order), self.batch):
                b = order[start:start + self.batch]
                u = torch.from_numpy(users[b]); i = torch.from_numpy(pos[b]); j = torch.from_numpy(neg[b])
                pu, qi, qj = self.P(u), self.Q(i), self.Q(j)
                diff = (pu * qi).sum(1) - (pu * qj).sum(1)
                loss = -F.logsigmoid(diff).mean() + self.l2 * (pu.pow(2).sum(1) + qi.pow(2).sum(1) + qj.pow(2).sum(1)).mean()
                opt.zero_grad(); loss.backward(); opt.step()
                total += loss.item() * len(b)
            # Early stopping on validation NDCG@10 (not on the training loss).
            score = harness.evaluate(self, data, items, "val", max_users=self.eval_users)["ndcg@10"]
            self.history.append({"epoch": epoch, "loss": total / len(users), "val_ndcg@10": score})
            if self.verbose:
                print(f"  [mf-bpr] epoch {epoch:2d} loss {total / len(users):.4f} val ndcg@10 {score:.4f}")
            if score > best:
                best, bad = score, 0
                best_state = (self.P.weight.detach().clone(), self.Q.weight.detach().clone())
            else:
                bad += 1
                if bad >= self.patience:
                    break
        self.P.weight.data, self.Q.weight.data = best_state
        self.best_val = best
        return self

    @torch.no_grad()
    def score_histories(self, histories, users=None):
        if users is None:
            raise ValueError("MF-BPR is transductive: it needs eval-user indices")
        return (self.P.weight[torch.as_tensor(users)] @ self.Q.weight.T).numpy()
