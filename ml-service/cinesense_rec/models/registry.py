"""Learned models available to the evaluation runner."""
from cinesense_rec.models.mf_bpr import MFBPR
from cinesense_rec.models.two_tower import TwoTower

MODELS = {
    "mf_bpr": MFBPR,
    "two_tower": TwoTower,
}
