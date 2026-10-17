"""Text templates: catalog row -> string to embed. Versioned by name.

Never include `tmdb_recommendation_keys` here: the Stage 2 benchmark uses
them as ground truth, so putting them in the text would leak the answer.
"""
from __future__ import annotations

from typing import Callable

import pandas as pd


def _join(values, limit: int | None = None) -> str:
    vals = [str(v).strip() for v in (list(values) if values is not None else []) if str(v).strip()]
    return ", ".join(vals[:limit] if limit else vals)


def t1_overview(r: pd.Series) -> str:
    return r["overview"] or r["title"]


def t2_meta_overview(r: pd.Series) -> str:
    year = f" ({r['year']})" if pd.notna(r["year"]) else ""
    parts = [f"{r['title']}{year}."]
    if len(r["genres"]):
        parts.append(f"Genres: {_join(r['genres'])}.")
    if len(r["keywords"]):
        parts.append(f"Keywords: {_join(r['keywords'], 15)}.")
    if r["overview"]:
        parts.append(r["overview"])
    return " ".join(parts)


def t3_meta_people(r: pd.Series) -> str:
    extra = []
    if len(r["cast"]):
        extra.append(f"Starring: {_join(r['cast'], 5)}.")
    if len(r["directors"]):
        label = "Directed by" if r["media_type"] == "movie" else "Created by"
        extra.append(f"{label} {_join(r['directors'], 3)}.")
    return " ".join([t2_meta_overview(r), *extra])


TEMPLATES: dict[str, Callable[[pd.Series], str]] = {
    "T1": t1_overview,
    "T2": t2_meta_overview,
    "T3": t3_meta_people,
}


def render(df: pd.DataFrame, template: str) -> list[str]:
    fn = TEMPLATES[template]
    return [fn(r) for _, r in df.iterrows()]
