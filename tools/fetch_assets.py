#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (C) 2026 Justin McAllister K5EM
"""Fetch and build the vendored libraries and geodata under site/{vendor,geo}. Standard library only.

Downloads each pinned URL, refuses any whose sha256 differs, writes vendor files verbatim, and builds the derived
geodata (lakes, admin-1 US/Canada, glaciers). Derived files are deterministic and have pins of their own (url None).
`--record` writes nothing and prints the pins for the current downloads and builds, to paste into PINS.
The pinned cty.dat in tools/ref/ is checked against its pin, never re-downloaded.
"""
import argparse
import hashlib
import json
import sys
import urllib.request
from pathlib import Path

JSDELIVR = "https://cdn.jsdelivr.net/npm"
NE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson"
LAKES_URL = f"{NE}/ne_50m_lakes.geojson"
ADMIN1_URL = f"{NE}/ne_50m_admin_1_states_provinces.geojson"
GLACIERS_URL = f"{NE}/ne_110m_glaciated_areas.geojson"
SITE = Path(__file__).resolve().parents[1] / "site"

# (url, sha256, dest under site/). dest None: downloaded and used, not stored. url None: built by this tool.
PINS = [
    (f"{JSDELIVR}/d3@7.9.2/dist/d3.min.js",
     "912111098ea99503a6f4967361d2bbdc9dbf58cf9c678c8e27e5b02d1a07f0c1", "vendor/d3-7.9.2.min.js"),
    (f"{JSDELIVR}/d3@7.9.2/LICENSE",
     "2a6d2d5f32ba0b755ddbc1c833f766e30cdbe6ebe9a6d4e3e24427721f0b63d3", "vendor/d3-7.9.2.LICENSE"),
    (f"{JSDELIVR}/topojson-client@3.1.0/dist/topojson-client.min.js",
     "25cd02ae486cc5063e0215a4e4cfb15de83700c87ac48bac4d57dc6aaf3ebb89", "vendor/topojson-client-3.1.0.min.js"),
    (f"{JSDELIVR}/topojson-client@3.1.0/LICENSE",
     "4c4d15b635e04e691825a76db7d33f7f2033b55669a7430011694f31e6c65999", "vendor/topojson-client-3.1.0.LICENSE"),
    (f"{JSDELIVR}/world-atlas@2.0.2/countries-50m.json",
     "04342cdc1e3016bcd7db1630de95684d67b79fe3c8c460321e87aef469502394", "geo/countries-50m-2.0.2.json"),
    (LAKES_URL, "d350b75978b26fe839b797c2c529b2fb8f47fb3983c03f4964e36d5df9378a52", None),
    (None, "7c6a94b79b5e263a79c2ff3084ac47e4206bd2aac52fdc0e2cbcc4d2c06eeca6", "geo/lakes-50m-v5.1.2.json"),
    (ADMIN1_URL, "69a0e06e640b2d505858ae1cb63034e4677f3000b35a98e16312932b98c426b9", None),
    (None, "5a911818542a09c1c35e2dbc7ec7a2d2a70a72d7f4e99edff33ebcf353c0dcf3", "geo/admin1-us-ca.json"),
    (GLACIERS_URL, "e61e3f45e22f087f861ac2fda6258fc15c849a216d74c27ccf0164eeafbd950a", None),
    (None, "eccd48bd830f12ec951150f749e8ce46f0f85ce22b2d315c316e92ffe1dda12c", "geo/glaciers-110m-v5.1.2.json"),
]
# Reference inputs and derived files under tools/ref/ (not served): (url, sha256, path under tools/ref/).
# cty.dat is not re-downloaded (the "current" URL moves); the committed copy is the pinned input.
REF = Path(__file__).resolve().parent / "ref"
CTY_URL = "https://www.country-files.com/cty/cty.dat"
CTY_PIN = (CTY_URL, "9c7896b7e29bef387459f08889b8f6276efc7a582d0a87934ab568fc5a0172dc", "cty-20261126.dat")
GREAT_LAKES = {"Lake Superior", "Lake Michigan", "Lake Huron", "Lake Erie", "Lake Ontario"}
# Natural Earth `postal` values that differ from the code the build uses; filled in if any are found.

def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _round(c, nd):
    if c and isinstance(c[0], (int, float)):
        return [round(v, nd) for v in c]
    return [_round(x, nd) for x in c]


def _dump(obj) -> bytes:
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False, sort_keys=True).encode("utf-8")


def _area(ring) -> float:
    return sum(x1 * y2 - x2 * y1 for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1])) / 2


def rewind_polygon(poly):
    """Exterior ring clockwise (signed area negative, lon=x lat=y), holes counter-clockwise."""
    out = []
    for i, ring in enumerate(poly):
        a = _area(ring[:-1])
        if (i == 0 and a > 0) or (i > 0 and a < 0):
            ring = ring[::-1]
        out.append(ring)
    return out


def rewind(g):
    if g["type"] == "Polygon":
        return {"type": "Polygon", "coordinates": rewind_polygon(g["coordinates"])}
    return {"type": "MultiPolygon", "coordinates": [rewind_polygon(p) for p in g["coordinates"]]}


def build_lakes(raw: bytes) -> bytes:
    out = []
    for f in json.loads(raw)["features"]:
        p = f["properties"]
        if p.get("scalerank", 99) <= 3 or p.get("name") in GREAT_LAKES:
            g = f["geometry"]
            out.append({"type": "Feature", "properties": {"name": p.get("name")},
                        "geometry": {"type": g["type"], "coordinates": _round(g["coordinates"], 2)}})
    return json.dumps({"type": "FeatureCollection", "features": out}, separators=(",", ":"),
                      ensure_ascii=False).encode("utf-8")


def build_glaciers(raw: bytes) -> bytes:
    """The light theme's land-cover hint: glaciated areas, geometry only, 0.01 degree."""
    out = [{"type": "Feature", "properties": {},
            "geometry": rewind({"type": f["geometry"]["type"], "coordinates": _round(f["geometry"]["coordinates"], 2)})}
           for f in json.loads(raw)["features"]]
    return _dump({"type": "FeatureCollection", "features": out})


def build_admin1(raw: bytes) -> bytes:
    out = []
    for f in json.loads(raw)["features"]:
        p = f["properties"]
        if p.get("adm0_a3") not in ("USA", "CAN"):
            continue
        g = f["geometry"]
        g = rewind({"type": g["type"], "coordinates": _round(g["coordinates"], 2)})
        out.append({"type": "Feature", "geometry": g,
                    "properties": {"code": p["postal"], "name": p["name"], "country": p["adm0_a3"],
                                   "lon": p["longitude"], "lat": p["latitude"]}})
    out.sort(key=lambda f: (f["properties"]["country"], f["properties"]["code"]))
    return _dump({"type": "FeatureCollection", "features": out})


def build_all(got: dict) -> dict:
    """dest -> bytes for every derived file."""
    return {"geo/lakes-50m-v5.1.2.json": build_lakes(got[LAKES_URL]),
            "geo/admin1-us-ca.json": build_admin1(got[ADMIN1_URL]),
            "geo/glaciers-110m-v5.1.2.json": build_glaciers(got[GLACIERS_URL])}


def download(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "cq-ww-skimviz-fetch-assets"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--record", action="store_true", help="print pins for the current downloads and builds")
    args = ap.parse_args(argv)

    got = {}
    for url, pin, _dest in PINS:
        if url is None:
            continue
        data = download(url)
        if not args.record and sha256(data) != pin:
            print(f"REFUSED {url}: sha256 {sha256(data)} != pinned {pin}", file=sys.stderr)
            return 1
        got[url] = data
    built = build_all(got)
    cty = (REF / CTY_PIN[2]).read_bytes()

    if args.record:
        for url, _pin, dest in PINS:
            data = got[url] if url is not None else built[dest]
            print(f"{(url or 'built')!r}, {sha256(data)!r}, {dest!r}")
        print(f"{CTY_URL!r}, {sha256(cty)!r}, {CTY_PIN[2]!r}")
        return 0

    if sha256(cty) != CTY_PIN[1]:
        print("tools/ref cty.dat sha256 differs from its pin; nothing written", file=sys.stderr)
        return 1

    for url, pin, dest in PINS:
        if url is None and sha256(built[dest]) != pin:
            print(f"{dest} sha256 {sha256(built[dest])} != pinned {pin}; nothing written", file=sys.stderr)
            return 1
    for url, _pin, dest in PINS:
        if dest is not None:
            (SITE / dest).parent.mkdir(parents=True, exist_ok=True)
            (SITE / dest).write_bytes(got[url] if url is not None else built[dest])
    print("ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
