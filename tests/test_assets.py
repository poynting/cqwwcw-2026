# SPDX-License-Identifier: MIT
# Copyright (C) 2026 Justin McAllister K5EM
import hashlib
import json
from pathlib import Path

from tools import fetch_assets

ROOT = Path(__file__).resolve().parents[1]
GEO = ROOT / "site/geo"
STATES = ("AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK "
          "OR PA RI SC SD TN TX UT VT VA WA WV WI WY").split()
PROVS = "AB BC MB NB NL NS NT NU ON PE QC SK YT".split()


def _features(name):
    return json.loads((GEO / name).read_text())["features"]


def _area(ring):
    return sum(x1 * y2 - x2 * y1 for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1])) / 2


def _exteriors(g):
    polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
    return [p[0] for p in polys]


def test_pinned_files_match():
    served = [(pin, dest) for _url, pin, dest in fetch_assets.PINS if dest is not None]
    assert served
    for pin, dest in served:
        assert hashlib.sha256((ROOT / "site" / dest).read_bytes()).hexdigest() == pin, dest
    _url, pin, name = fetch_assets.CTY_PIN
    assert hashlib.sha256((ROOT / "tools/ref" / name).read_bytes()).hexdigest() == pin, name


def test_rewound_polygons_are_clockwise():
    for name in ("admin1-us-ca.json", "glaciers-110m-v5.1.2.json"):
        for f in _features(name):
            for ring in _exteriors(f["geometry"]):
                assert _area(ring) < 0, (name, f["properties"])


def test_admin1_complete():
    feats = _features("admin1-us-ca.json")
    codes = {f["properties"]["code"] for f in feats}
    assert codes >= set(STATES) | {"DC"} | set(PROVS)
    for f in feats:
        assert set(f["properties"]) == {"code", "name", "country", "lon", "lat"}


def test_state_points_inside_bbox():
    pts = {f["properties"]["code"]: f["properties"] for f in _features("admin1-us-ca.json")}
    assert -170 <= pts["AK"]["lon"] <= -140 and 55 <= pts["AK"]["lat"] <= 70
    assert -160 <= pts["HI"]["lon"] <= -154
    assert -121.5 <= pts["WA"]["lon"] <= -119
