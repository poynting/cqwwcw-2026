# SPDX-License-Identifier: MIT
# Copyright (C) 2026 Justin McAllister K5EM
"""The build on a small synthetic CSV (made-up calls in real cty.dat prefixes)."""
import csv
import json

import pytest

from tools import build_data as bd

T0 = bd.START
ROWS = [  # t, station, band, call, label
    (T0 + 10, "cwskimd-a", "40", "DL1XYZ", "confirmed"),
    (T0 + 10, "cws7300", "40", "DL1XYZ", "confirmed"),
    (T0 + 70, "cwskimd-b", "20", "JA1XYZ", "unverified"),
    (T0 + 80, "cws7301", "20", "JA1XZY", "contradicted"),
    (T0 + 90, "cwskimd-a", "15", "W6XYZ", "confirmed"),
    (T0 + 95, "cwskimd-a", "15", "W1XYZ", "confirmed"),
    (T0 + 99, "cwskimd-a", "15", "VE7XYZ", "confirmed"),
    (T0 + 120, "cwskimd-a", "80", "RA0XYZ/MM", "confirmed"),
    (T0 + 130, "cwskimd-a", "30", "DL1XYZ", "confirmed"),         # WARC: not a contest band
    (T0 + 140, "cws7301", "15", "W6XYZ", "confirmed"),            # a call heard again keeps its id
    (T0 - 1, "cwskimd-a", "40", "DL2XYZ", "confirmed"),          # before the window
    (bd.END, "cwskimd-a", "40", "DL3XYZ", "confirmed"),          # at its end (excluded)
]


@pytest.fixture
def csv_path(tmp_path):
    p = tmp_path / "spots.csv"
    with open(p, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["t", "station", "band", "khz", "call", "snr", "wpm", "kind", "label", "rbn_count"])
        for t, st, band, call, label in ROWS:
            w.writerow([f"{t:.3f}", st, band, "7020.0", call, 10, 30, "", label, 1])
    return p


def built(csv_path, tmp_path):
    bd.build(csv_path, tmp_path / "out")
    return json.loads((tmp_path / "out" / f"{bd.NAME}.json").read_text())


def spots(d):
    t, out = 0, []
    for dt, loc, f in zip(d["spots"]["t"], d["spots"]["loc"], d["spots"]["f"]):
        t += dt
        l = d["locs"][loc]
        out.append((t, d["entities"][l[3]], l[2], l[4], d["bands"][f >> 4], d["stations"][(f >> 1) & 7], f & 1))
    return out


def test_selection_and_encoding(csv_path, tmp_path):
    d = built(csv_path, tmp_path)
    assert d["window"] == ["2026-11-28T00:00:00Z", "2026-11-30T00:00:00Z"]
    assert d["stations"] == ["cwskimd-a", "cwskimd-b", "cws7300", "cws7301"]
    assert d["bands"] == ["40m", "20m", "15m"]  # only the bands kept (no 80m: the /MM spot is dropped)
    assert d["spots"]["c"] == [0, 0, 1, 2, 3, 4, 2]  # call ids by first appearance; W6XYZ heard again keeps 2
    assert spots(d) == [
        (10, "Fed. Rep. of Germany", 14, "", "40m", "cwskimd-a", 0),
        (10, "Fed. Rep. of Germany", 14, "", "40m", "cws7300", 0),
        (70, "Japan", 25, "", "20m", "cwskimd-b", 1),
        (90, "United States", 3, "US6", "15m", "cwskimd-a", 0),
        (95, "United States", 5, "US1", "15m", "cwskimd-a", 0),
        (99, "Canada", 3, "CA:BC", "15m", "cwskimd-a", 0),
        (140, "United States", 3, "US6", "15m", "cws7301", 0),
    ]


def test_counts(csv_path):
    kept, cnt = bd.select(bd.read_spots(csv_path))
    assert kept[0] == bd.Spot(T0 + 10, bd.cty.lookup("DL1XYZ"), "40m", "cwskimd-a", 0, "DL1XYZ")
    assert cnt == {"kept:confirmed": 6, "kept:unverified": 1, "dropped:contradicted": 1, "dropped:no_zone": 1,
                   "dropped:warc": 1}


def test_zone_report(csv_path):
    kept, _ = bd.select(bd.read_spots(csv_path))
    missing = sorted(set(range(1, 41)) - {3, 5, 14})  # the unverified JA (zone 25) does not count
    assert bd.zone_report(kept) == f"confirmed: 3/40 CQ zones (missing {missing}), 3 DXCC entities"


def test_points(csv_path, tmp_path):
    d = built(csv_path, tmp_path)
    by_region = {l[4]: l for l in d["locs"]}
    assert d["regions"] == {"CA:BC": ["BC"], "US1": "CT ME MA NH RI VT".split(), "US6": ["CA"]}
    lon, lat = by_region["US6"][:2]
    assert -122 < lon < -118 and 35 < lat < 39  # California's label point
    lon, lat = by_region["US1"][:2]
    assert -73 < lon < -69 and 42 < lat < 45  # the mean of New England's
    de = next(l for l in d["locs"] if d["entities"][l[3]] == "Fed. Rep. of Germany")
    assert 5 < de[0] < 15 and 47 < de[1] < 55


def test_deterministic(csv_path, tmp_path):
    for sub in ("a", "b"):
        bd.build(csv_path, tmp_path / sub)
    assert (tmp_path / "a" / f"{bd.NAME}.json").read_bytes() == (tmp_path / "b" / f"{bd.NAME}.json").read_bytes()


def test_the_data_carries_call_ids_not_calls(csv_path, tmp_path):
    bd.build(csv_path, tmp_path)
    raw = (tmp_path / f"{bd.NAME}.json").read_text()
    for _t, _s, _b, call, _l in ROWS:
        assert call not in raw


def _blob(**over):
    doc = {"name": bd.NAME, "title": bd.TITLE, "window": ["2026-11-28T00:00:00Z", "2026-11-30T00:00:00Z"],
           "bands": ["40m"], "stations": list(bd.STATIONS), "entities": ["Japan"],
           "locs": [[139.0, 36.0, 25, 0, ""], [-120.0, 37.0, 3, 0, "US6"]], "regions": {"US6": ["CA"]},
           "spots": {"t": [5], "loc": [0], "f": [0], "c": [0]}}
    doc.update(over)
    return json.dumps(doc, sort_keys=True, separators=(",", ":")).encode()


def test_check_public_rejects_a_hidden_duplicate_key():
    blob = _blob()
    with pytest.raises(SystemExit):
        bd.check_public(b'{"name":"JA1XYZ",' + blob[1:], {"JA1XYZ"})


def test_check_public_accepts_a_good_file():
    bd.check_public(_blob(), {"JA1XYZ"})


@pytest.mark.parametrize("over", [
    {"entities": ["JA1XYZ"]},                              # not a cty.dat entity name
    {"title": "JA1XYZ"},                                   # a stray string, and a call
    {"locs": [[139.0, 36.0, 25, 0, "JA1XYZ"]]},            # a region that is not US#/CA:XX
    {"locs": [[139.123, 36.0, 25, 0, ""]]},                # more than 2 decimals
    {"locs": [[139.0, 36.0, 41, 0, ""]]},                  # no zone 41
    {"spots": {"t": [5], "loc": [2], "f": [0], "c": [0]}},  # a loc out of range
    {"spots": {"t": [5], "loc": [0], "f": [0], "c": [1]}},  # a call id out of range
    {"regions": {"US6": ["JA1XYZ"]}},                      # not an admin-1 code
    {"regions": {}},                                       # a region without its codes
    {"regions": {"US6": ["WA"]}},                          # codes that are not the region's
    {"window": ["2000-01-01T00:00:00Z", "2000-01-03T00:00:00Z"]},  # not the contest window
    {"spots": {"t": [5], "loc": [0], "f": [0], "c": [0], "call": ["JA1XYZ"]}},
    {"extra": 1},
])
def test_check_public_rejects(over):
    with pytest.raises(SystemExit):
        bd.check_public(_blob(**over), {"JA1XYZ"})


def test_station_point_trusts_only_matching_answers():
    pts = {
        "W6XYZ": {"lat": 37.44, "lon": -122.21, "precision": "station", "source": "fcc"},
        "UA3XYZ": {"lat": 55.75, "lon": 37.62, "precision": "station", "source": "qrz", "land": "Russia"},
        "DL1XYZ": {"lat": 48.1, "lon": 11.6, "precision": "station", "source": "qrz", "land": "Germany"},
        "JA1XYZ": {"lat": 48.1, "lon": 11.6, "precision": "station", "source": "qrz", "land": "Germany"},  # wrong land
        "F5XYZ": {"lat": 46.0, "lon": 2.0, "precision": "country", "source": "qrz", "land": "France"},
        "HR5/F2XYZ": {"lat": 45.0, "lon": 3.0, "precision": "station", "source": "qrz", "land": "France"},
        "VE7XYZ": {"lat": 49.0, "lon": -123.0, "precision": "station", "source": "fcc"},  # FCC for a Canadian call
        "K9XYZ": {"miss": "insufficient"},
    }
    sp = lambda call: bd.station_point(call, bd.cty.lookup(call), pts)
    near = lambda p, q: p is not None and all(abs(a - b) < 0.05 for a, b in zip(p, q))
    assert near(sp("W6XYZ"), (-122.2, 37.4))    # to 0.1 degree, dithered
    assert near(sp("UA3XYZ"), (37.6, 55.8))     # QRZ's "Russia" names European Russia
    assert near(sp("DL1XYZ"), (11.6, 48.1))     # and "Germany" the Fed. Rep. of Germany
    for call in ("JA1XYZ", "F5XYZ", "HR5/F2XYZ", "VE7XYZ", "K9XYZ", "N0XYZ"):
        assert sp(call) is None, call


def test_station_points_become_places(csv_path, tmp_path):
    pts = tmp_path / "points.json"
    pts.write_text(json.dumps({"W6XYZ": {"lat": 37.44, "lon": -122.21, "precision": "station", "source": "fcc"}}))
    cnt = bd.build(csv_path, tmp_path / "out", pts)
    d = json.loads((tmp_path / "out" / f"{bd.NAME}.json").read_text())
    lon, lat = bd.station_point("W6XYZ", bd.cty.lookup("W6XYZ"), json.loads(pts.read_text()))
    assert [lon, lat, 3, d["entities"].index("United States"), "US6"] in d["locs"]
    assert (cnt["placed:confirmed_spots_at_station"], cnt["placed:confirmed_spots_at_place"]) == (2, 4)
    assert (cnt["placed:confirmed_calls_at_station"], cnt["placed:confirmed_calls"]) == (1, 4)


def test_dither_is_fixed_per_call_and_small():
    offs = {bd.dither(f"K{i}XYZ") for i in range(10)} | {bd.dither(f"DL{i}ABC") for i in range(10)}
    assert len(offs) > 5 and all(abs(v) < 0.05 for o in offs for v in o)
    assert bd.dither("K5EM") == bd.dither("K5EM")
