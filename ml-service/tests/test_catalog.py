"""Catalog flatten / build / validate tests on hand-made TMDB payloads."""
import pandas as pd
import pytest

from cinesense_rec.data.catalog import build_catalog
from cinesense_rec.data.enrich import flatten, prune_details
from cinesense_rec.data.validate import catalog_stats, check_invariants


def movie_payload(i=1, **over):
    d = {
        "id": i, "title": f"Movie {i}", "original_title": f"Movie {i}", "original_language": "en",
        "overview": "A story.", "genres": [{"id": 28, "name": "Action"}], "release_date": "1999-03-31",
        "runtime": 120, "vote_average": 7.5, "vote_count": 100, "popularity": 10.0,
        "poster_path": "/p.jpg", "adult": False,
        "keywords": {"keywords": [{"id": 1, "name": "hero"}]},
        "credits": {"cast": [{"name": f"Actor {n}", "order": n} for n in range(30)],
                    "crew": [{"job": "Director", "name": "Dir"}, {"job": "Writer", "name": "W"}]},
        "videos": {"results": [{"site": "YouTube", "type": "Teaser", "key": "t"},
                               {"site": "YouTube", "type": "Trailer", "key": "T", "official": True}]},
        "watch/providers": {"results": {"IN": {"flatrate": [{"provider_id": 8}]}}},
        "recommendations": {"results": [{"id": 2, "media_type": "movie"}]},
        "external_ids": {"imdb_id": "tt1"},
    }
    d.update(over)
    return d


def tv_payload(i=10, **over):
    d = {
        "id": i, "name": f"Show {i}", "original_name": f"Show {i}", "original_language": "hi",
        "overview": "", "genres": [{"id": 10765, "name": "Sci-Fi & Fantasy"}],
        "first_air_date": "2011-04-17", "episode_run_time": [], "number_of_seasons": 3,
        "last_episode_to_air": {"runtime": 45}, "vote_average": 8.0, "vote_count": 50,
        "popularity": 5.0, "poster_path": "/s.jpg", "created_by": [{"name": "Creator"}],
        "keywords": {"results": [{"id": 2, "name": "dragon"}]},
        "credits": {"cast": [], "crew": []}, "videos": {"results": []},
        "watch/providers": {"results": {}}, "recommendations": {"results": []},
        "external_ids": {"imdb_id": None},
    }
    d.update(over)
    return d


def test_movie_flatten_handles_movie_quirks():
    row = flatten("movie:1", prune_details(movie_payload(), "movie"))
    assert row["cast"] == [f"Actor {n}" for n in range(5)]
    assert row["directors"] == ["Dir"]
    assert row["keywords"] == ["hero"]
    assert row["trailer_key"] == "T"  # official trailer beats teaser
    assert row["platforms_from_details"] == ["netflix"]
    assert row["tmdb_recommendation_keys"] == ["movie:2"]
    assert row["year"] == 1999 and row["runtime"] == 120


def test_tv_flatten_handles_tv_quirks():
    row = flatten("tv:10", prune_details(tv_payload(), "tv"))
    assert row["keywords"] == ["dragon"]  # TV keywords live under "results"
    assert row["directors"] == ["Creator"]  # created_by, not crew
    assert row["runtime"] == 45  # fallback to last aired episode
    assert row["seasons"] == 3
    assert row["text_quality"] == "ok"  # keywords present even with empty overview


def test_low_text_quality_when_no_overview_and_no_keywords():
    p = prune_details(tv_payload(keywords={"results": []}), "tv")
    assert flatten("tv:10", p)["text_quality"] == "low"


def build(details, candidates, ml_keys=()):
    cands = pd.DataFrame({"key": list(candidates), "available_on": list(candidates.values())})
    links = pd.DataFrame({"key": list(ml_keys), "movieId": range(len(ml_keys))}) if ml_keys else None
    return build_catalog(cands, details, links, snapshot="2026-10-17")


def test_cleaning_rules():
    details = {
        "movie:1": prune_details(movie_payload(1), "movie"),
        "movie:2": prune_details(movie_payload(2, adult=True), "movie"),
        "movie:3": prune_details(movie_payload(3, poster_path=None), "movie"),  # no poster, not eval
        "movie:4": prune_details(movie_payload(4, poster_path=None), "movie"),  # no poster, eval
        "movie:5": None,  # 404
        "tv:10": prune_details(tv_payload(), "tv"),
    }
    cands = {"movie:1": ["netflix"], "movie:2": ["netflix"], "movie:3": ["prime"],
             "movie:4": ["prime"], "movie:5": ["zee5"], "tv:10": ["sonyliv"]}
    df, report = build(details, cands, ml_keys=("movie:4",))
    assert set(df["key"]) == {"movie:1", "movie:4", "tv:10"}
    assert report["adult_dropped"] == 1 and report["no_poster_dropped"] == 1
    assert report["missing_details"] == 1
    m4 = df.set_index("key").loc["movie:4"]
    assert not m4["in_streaming_catalog"] and m4["in_eval_universe"] and len(m4["available_on"]) == 0


def test_invariants_catch_duplicates_and_bad_keys():
    details = {"movie:1": prune_details(movie_payload(1), "movie")}
    df, _ = build(details, {"movie:1": ["netflix"]})
    bad = pd.concat([df, df.assign(key="603")], ignore_index=True)
    assert any("malformed" in e for e in check_invariants(bad, catalog_stats(bad)))
    dup = pd.concat([df, df], ignore_index=True)
    assert any("duplicate" in e for e in check_invariants(dup, catalog_stats(dup)))


@pytest.mark.parametrize("platform", ["prime", "hotstar"])
def test_invariants_flag_thin_platforms(platform):
    details = {"movie:1": prune_details(movie_payload(1), "movie")}
    df, _ = build(details, {"movie:1": ["netflix"]})
    errors = check_invariants(df, catalog_stats(df))
    assert any(f"platform {platform}" in e for e in errors)
