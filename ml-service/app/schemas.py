"""Pydantic models mirroring docs/CONTRACT.md (v1)."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

Event = Literal["watched", "interested", "liked", "disliked", "skipped"]
Platform = Literal["netflix", "prime", "hotstar", "sonyliv", "zee5"]
KEY_PATTERN = r"^(movie|tv):\d+$"


class HistoryItem(BaseModel):
    key: str
    event: Event
    rating: float | None = Field(default=None, ge=1, le=10)
    ts: str | None = None


class User(BaseModel):
    history: list[HistoryItem] = Field(default_factory=list, max_length=2000)


class Context(BaseModel):
    mood_text: str | None = Field(default=None, max_length=500)
    mode: Literal["feed", "decider", "similar"] = "feed"
    seed: int | None = None
    seed_key: str | None = Field(default=None, pattern=KEY_PATTERN)  # additive: "similar" mode
    now: float | None = None  # additive: epoch seconds, for deterministic tests


class Filters(BaseModel):
    media_type: Literal["movie", "tv"] | None = None
    platforms: list[Platform] | None = None
    genres_include: list[str] | None = None
    genres_exclude: list[str] | None = None
    min_rating: float | None = Field(default=None, ge=0, le=10)
    max_runtime: int | None = Field(default=None, gt=0)
    year_from: int | None = None
    year_to: int | None = None
    languages: list[str] | None = None


class RecommendRequest(BaseModel):
    user: User = Field(default_factory=User)
    context: Context = Field(default_factory=Context)
    filters: Filters = Field(default_factory=Filters)
    k: int = Field(default=20, ge=1, le=100)
    exclude_keys: list[str] | None = Field(default=None, max_length=2000)


class Reason(BaseModel):
    type: Literal["because_liked", "shared_genre", "quality", "mood_match"]
    payload: dict


class Item(BaseModel):
    key: str
    title: str
    year: int | None
    media_type: Literal["movie", "tv"]
    poster_path: str | None
    rating: float
    votes: int
    genres: list[str]
    platforms: list[str]
    overview: str
    score: float
    reasons: list[Reason]


class Diagnostics(BaseModel):
    model_config = ConfigDict(extra="allow")
    n_candidates: int
    n_after_filters: int
    relaxation_hint: str | None = None
    degraded: bool | None = None


class RecommendResponse(BaseModel):
    model_version: str
    items: list[Item]
    diagnostics: Diagnostics


class SearchRequest(BaseModel):
    """Agent search: mood text + filters, optional history for personalization."""
    query: str = Field(min_length=1, max_length=500)
    filters: Filters = Field(default_factory=Filters)
    user: User = Field(default_factory=User)
    k: int = Field(default=10, ge=1, le=50)
    exclude_keys: list[str] | None = None


class RankRequest(BaseModel):
    user: User = Field(default_factory=User)
    candidate_keys: list[str] = Field(max_length=1000)


class RankResponse(BaseModel):
    model_version: str
    keys: list[str]
    scores: list[float]


class TasteRequest(BaseModel):
    user: User = Field(default_factory=User)
