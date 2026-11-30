#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (C) 2026 Justin McAllister K5EM
"""Build site/data/<name>.json from the skimmer spots CSV extracted from the cwskimviz contest database.

The CSV has one row per spot: t (heard time, epoch seconds), station (the skimmer), band ("40"), call, label
(confirmed / contradicted / unverified) and a few more columns this build ignores. Contradicted spots (busts) and
WARC-band spots are dropped. Each kept spot gets its DXCC entity, CQ zone and region from tools/cty.py, and a place:
the station's own point from cwlocate's answers (tools/locate_points.py) where they can be trusted, else its call
area's, province's or entity's point. The output carries an id per call, not the call; `check_public` checks its
structure. Output is deterministic.

    python3 tools/build_data.py --csv data/cqww-cw-2026-spots.csv [--points tools/ref/locate_points.json] [--out site/data]
"""
import argparse
import csv
import hashlib
import json
import re
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import NamedTuple

REPO = Path(__file__).resolve().parents[1]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tools import cty  # noqa: E402

NAME = "cqww-cw-2026"
TITLE = "CQ WW CW 2026"
START, END = 1795824000, 1795996800  # Sat 2026-11-28 00:00Z to Mon 2026-11-30 00:00Z
# The contest bands. WARC spots (30, 17 and 12 m: outside the contest) are dropped.
BANDS = "160m 80m 40m 20m 15m 10m".split()
WARC = {"60m", "30m", "17m", "12m"}
# The skimmers (the page groups them by antenna: a and 7300 on the 40 m vertical, b and 7301 on the EFHW).
STATIONS = ("cwskimd-a", "cwskimd-b", "cws7300", "cws7301")
LABELS = {"confirmed": 0, "unverified": 1}  # the flag bit; contradicted spots are never kept
DOC_KEYS = {"name", "title", "window", "bands", "stations", "entities", "locs", "regions", "spots"}
_ISO_Z = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
_REGION = re.compile(r"^(US\d|CA:[A-Z]{2})?$")


class Spot(NamedTuple):
    """A kept spot."""
    t: int           # heard time, epoch seconds
    hit: cty.Hit     # entity, zone, region
    band: str        # "40m"
    station: str     # one of STATIONS
    unverified: int  # 0 confirmed, 1 unverified
    call: str


def _iso(t: int) -> str:
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def admin1_points() -> dict:
    """{'USA:WA': (lon, lat), 'CAN:BC': ...}: the admin-1 label points."""
    d = json.loads((REPO / "site/geo/admin1-us-ca.json").read_text())
    return {f"{f['properties']['country']}:{f['properties']['code']}": (f["properties"]["lon"], f["properties"]["lat"])
            for f in d["features"]}


def region_codes(region: str) -> list:
    """The admin-1 codes a region fills: a US call area's states, or a province."""
    return cty.US_AREA_STATES[region[2:]].split() if region.startswith("US") else [region[3:]]


def region_point(hit: cty.Hit, admin: dict):
    """A place's map point: a US call area's mean state label point, a province's label point, else the entity's."""
    if hit.region.startswith("US"):
        pts = [admin[f"USA:{s}"] for s in region_codes(hit.region)]
        return sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)
    if hit.region.startswith("CA:"):
        return admin[f"CAN:{hit.region[3:]}"]
    return hit.place.lon, hit.place.lat


# --- station points (tools/locate_points.py: cwlocate's cached answers) ------------------------------------------------

DEFAULT_POINTS = REPO / "tools" / "ref" / "locate_points.json"
# QRZ's `land` (normalized) -> the cty.dat entity names (normalized) it may stand for, where they differ in more than
# case and punctuation (from sr-results-viz). Nothing is fuzzy-matched.
LAND_ALIASES = {
    "germany": {"fed rep of germany"},
    "russia": {"european russia", "asiatic russia", "kaliningrad"},
    "st helena island": {"st helena"},
    "east kiribati": {"eastern kiribati"},
    "bosnia and herzegovina": {"bosnia herzegovina"},
    "madeira island": {"madeira islands"},
    "south korea": {"republic of korea"},
    "turkey": {"asiatic turkey", "european turkey"},
    "st maarten": {"sint maarten"},
    "pitcairn islands": {"pitcairn island"},
    "slovakia": {"slovak republic"},
    "usa": {"united states"},
    "cape verde": {"cabo verde"},
    "north macedonia republic of": {"north macedonia"},
    "macau": {"macao"},
}
# cty.dat entities an FCC licence address can place (US states and possessions).
FCC_ENTITIES = {"United States", "Alaska", "Hawaii", "Puerto Rico", "US Virgin Islands", "Guam", "American Samoa",
                "Mariana Islands"}


def norm_land(name) -> str:
    s = (name or "").casefold().replace("&", " and ")
    return " ".join("".join(ch if ch.isalnum() else " " for ch in s).split())


def land_matches(land, entity) -> bool:
    a, b = norm_land(land), norm_land(entity)
    return bool(a) and (a == b or b in LAND_ALIASES.get(a, ()))


def load_points(path) -> dict:
    return json.loads(Path(path).read_text()) if path and Path(path).exists() else {}


def dither(call: str):
    """A fixed offset (dlon, dlat) of under 0.05 degree each way for a call, from a hash of it: the points are kept to
    0.1 degree, and the offset keeps the map's dots and line ends off that grid. The same call always gets the same
    offset, so the build stays deterministic."""
    h = hashlib.sha256(call.encode()).digest()
    return tuple((h[i] % 9 - 4) / 100 for i in (0, 1))


def station_point(call: str, hit: cty.Hit, points: dict):
    """The call's cwlocate point (lon, lat), dithered, when it can be trusted, else None (the place point): a
    station- or region-precision answer, not for a portable call (any `/`: it may be the home address, not where it
    operated), from FCC for a US entity or from QRZ with a `land` that names the call's cty.dat entity."""
    e = points.get(call)
    if not e or "lat" not in e or "/" in call or e.get("portable") or e.get("precision") not in ("station", "region"):
        return None
    if e.get("source") == "fcc":
        ok = hit.entity.name in FCC_ENTITIES
    elif e.get("source") == "qrz":
        ok = land_matches(e.get("land"), hit.entity.name)
    else:
        ok = False
    if not ok:
        return None
    dlon, dlat = dither(call)
    lon, lat = round(float(e["lon"]), 1) + dlon, round(float(e["lat"]), 1) + dlat
    return round(min(180.0, max(-180.0, lon)), 2), round(min(90.0, max(-90.0, lat)), 2)


def read_spots(path):
    """[(t, station, band, call, label)] for the window's rows, contradicted included (counted, then dropped)."""
    out = []
    with open(path, newline="") as f:
        rd = csv.DictReader(f)
        need = {"t", "station", "band", "call", "label"}
        if not need <= set(rd.fieldnames or []):
            sys.stderr.write(f"{path}: needs columns {sorted(need)}\n")
            raise SystemExit(2)
        for r in rd:
            t = float(r["t"])
            if START <= t < END:
                out.append((int(t), r["station"], f"{r['band']}m", r["call"].strip().upper(), r["label"]))
    return out


def select(rows, lookup=cty.lookup):
    """The kept spots ([Spot]) and a Counter of what was kept and what was dropped and why."""
    cnt: Counter = Counter()
    kept = []
    for t, station, band, call, label in rows:
        if label not in LABELS:
            cnt[f"dropped:{label or 'no_label'}"] += 1
            continue
        if band in WARC:
            cnt["dropped:warc"] += 1
            continue
        if station not in STATIONS or band not in BANDS:
            cnt["dropped:station_or_band"] += 1
            continue
        hit = lookup(call)
        if hit is None:
            cnt["dropped:no_zone" if "/" in call else "dropped:no_entity"] += 1
            continue
        kept.append(Spot(t, hit, band, station, LABELS[label], call))
        cnt[f"kept:{label}"] += 1
    return kept, cnt


class Place(NamedTuple):
    """Where a spot's line ends: its entity, region and zone, and the map point."""
    entity: str
    region: str
    cq: int
    point: tuple  # (lon, lat), rounded to 0.01 degree


def places(kept, points: dict):
    """Each spot's Place, and whether it is the station's own point: the station's trusted cwlocate point
    (station_point), else its region's or entity's point."""
    admin, out, own = admin1_points(), [], []
    for spot in kept:
        h = spot.hit
        pt = station_point(spot.call, h, points)
        own.append(pt is not None)
        if pt is None:
            lon, lat = region_point(h, admin)
            pt = (round(lon, 2), round(lat, 2))
        out.append(Place(h.entity.name, h.region, h.cq, pt))
    return out, own


def delta(values) -> list:
    out, prev = [], 0
    for v in values:
        out.append(v - prev)
        prev = v
    return out


def render(kept, spot_places) -> bytes:
    """The page's data file. locs rows are [lon, lat, cq zone, entity index, region]; regions maps each region to the
    admin-1 codes it fills; spots are columns: t (seconds since the window start, delta-encoded), loc (index into
    locs), f (band index * 16 + station index * 2 + unverified) and c (the heard call as an opaque id, numbered by
    first appearance: it counts unique calls)."""
    entities = sorted({p.entity for p in spot_places})
    eidx = {n: i for i, n in enumerate(entities)}
    keys = sorted(set(spot_places))
    lidx = {k: i for i, k in enumerate(keys)}
    locs = [[k.point[0], k.point[1], k.cq, eidx[k.entity], k.region] for k in keys]
    bands = [b for b in BANDS if any(s.band == b for s in kept)]
    rows = sorted((s.t - START, lidx[p], bands.index(s.band) * 16 + STATIONS.index(s.station) * 2 + s.unverified,
                   s.call) for s, p in zip(kept, spot_places))
    cid: dict = {}
    doc = {"name": NAME, "title": TITLE, "window": [_iso(START), _iso(END)], "bands": bands,
           "stations": list(STATIONS), "entities": entities, "locs": locs,
           "regions": {r: region_codes(r) for r in sorted({k.region for k in keys if k.region})},
           "spots": {"t": delta(r[0] for r in rows), "loc": [r[1] for r in rows], "f": [r[2] for r in rows],
                     "c": [cid.setdefault(r[3], len(cid)) for r in rows]}}
    return json.dumps(doc, sort_keys=True, separators=(",", ":")).encode()


def _strings(o):
    if isinstance(o, str):
        yield o
    elif isinstance(o, dict):
        for v in o.values():
            yield from _strings(v)
    elif isinstance(o, list):
        for v in o:
            yield from _strings(v)


def _ints(v, lo, hi) -> bool:
    return isinstance(v, list) and all(type(x) is int and lo <= x < hi for x in v)


def check_public(blob: bytes, calls) -> None:
    """A structural whitelist of the output: the known keys and shapes, strings only from the fixed vocabulary and
    cty.dat's entity names, and no string equal to a digit-bearing call from the input. Exits 2 on a failure."""
    d = json.loads(blob)
    bad = []
    if d.get("window") != [_iso(START), _iso(END)]:
        bad.append("window")
    if json.dumps(d, sort_keys=True, separators=(",", ":")).encode() != blob:
        bad.append("not canonical JSON")  # a duplicate key could hide a string from the parsed view
    if set(d) != DOC_KEYS:
        bad.append("keys")
    t = cty._tables()
    cty_names = {e.name for e, _ in t.prefixes.values()} | {e.name for e, _ in t.exact.values()}
    ents, locs, sp = d.get("entities", []), d.get("locs", []), d.get("spots", {})
    if not (isinstance(ents, list) and set(ents) <= cty_names):
        bad.append("entities")
    if not (isinstance(locs, list) and all(
            isinstance(l, list) and len(l) == 5 and all(type(v) in (int, float) for v in l[:2])
            and -180 <= l[0] <= 180 and -90 <= l[1] <= 90 and round(l[0], 2) == l[0] and round(l[1], 2) == l[1]
            and type(l[2]) is int and 1 <= l[2] <= 40 and type(l[3]) is int and 0 <= l[3] < len(ents)
            and isinstance(l[4], str) and _REGION.match(l[4]) for l in locs)):
        bad.append("locs")
    n = len(sp.get("t", [])) if isinstance(sp, dict) else -1
    if not (isinstance(sp, dict) and set(sp) == {"t", "loc", "f", "c"} and _ints(sp["t"], 0, END - START)
            and _ints(sp["loc"], 0, len(locs)) and _ints(sp["f"], 0, 16 * len(d.get("bands", [])))
            and _ints(sp["c"], 0, n) and len(sp["c"]) == n
            and len(sp["loc"]) == n and len(sp["f"]) == n and sum(sp["t"]) < END - START):
        bad.append("spots")
    regions = d.get("regions", {})
    codes = set(admin1_points())
    if not (isinstance(regions, dict) and set(regions) == {l[4] for l in locs if isinstance(l, list) and l[4:] and l[4]}
            and all(_REGION.match(r) and v == region_codes(r) and all(
                f"{'USA' if r.startswith('US') else 'CAN'}:{c}" in codes for c in v) for r, v in regions.items())):
        bad.append("regions")
    allowed = set(BANDS) | set(STATIONS) | set(ents) | {NAME, TITLE}
    allowed |= {c for v in regions.values() if isinstance(v, list) for c in v if isinstance(c, str) and len(c) == 2}
    allowed |= {s for s in d.get("window", []) if isinstance(s, str) and _ISO_Z.match(s)}
    allowed |= {l[4] for l in locs if isinstance(l, list) and len(l) == 5 and isinstance(l[4], str)}
    strays = [s for s in _strings(d) if s not in allowed]
    if strays:
        bad.append(f"{len(strays)} disallowed strings")
    leaks = {s.upper() for s in _strings(d)} & {c for c in calls if any(ch.isdigit() for ch in c)}
    if leaks:
        bad.append(f"{len(leaks)} callsign matches")
    if bad:
        sys.stderr.write(f"public check failed: {', '.join(bad)}\n")
        raise SystemExit(2)


def zone_report(kept) -> str:
    """CQ zones heard (confirmed spots only) and the zones missing, for stderr."""
    confirmed = [s.hit for s in kept if not s.unverified]
    heard = {h.cq for h in confirmed}
    missing = sorted(set(range(1, 41)) - heard)
    ents = {h.entity.name for h in confirmed}
    return f"confirmed: {len(heard)}/40 CQ zones (missing {missing}), {len(ents)} DXCC entities"


def placed_counts(kept, own) -> Counter:
    """How many confirmed spots and calls end at the station's own point (the README quotes these)."""
    cnt, calls = Counter(), {}
    for spot, mine in zip(kept, own):
        if not spot.unverified:
            cnt["placed:confirmed_spots_at_station" if mine else "placed:confirmed_spots_at_place"] += 1
            calls[spot.call] = mine
    cnt["placed:confirmed_calls_at_station"], cnt["placed:confirmed_calls"] = sum(calls.values()), len(calls)
    return cnt


def build(csv_path: Path, out: Path, points_path=None) -> Counter:
    rows = read_spots(csv_path)
    kept, cnt = select(rows)
    spot_places, own = places(kept, load_points(points_path))
    cnt.update(placed_counts(kept, own))
    blob = render(kept, spot_places)
    check_public(blob, {r[3] for r in rows})
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{NAME}.json").write_bytes(blob)
    sys.stderr.write(zone_report(kept) + "\n")
    return cnt


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--csv", required=True, help="the spots CSV (see the README's The data)")
    ap.add_argument("--out", default=str(REPO / "site" / "data"))
    ap.add_argument("--points", default=str(DEFAULT_POINTS),
                    help="cwlocate answers from tools/locate_points.py (default: tools/ref/locate_points.json if it exists)")
    a = ap.parse_args(argv)
    cnt = build(Path(a.csv), Path(a.out), a.points)
    for k in sorted(cnt):
        sys.stderr.write(f"{k}: {cnt[k]}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
