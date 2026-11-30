# SPDX-License-Identifier: MIT
# Copyright (C) 2026 Justin McAllister K5EM
"""Callsign -> DXCC entity, CQ zone and map region, from the pinned cty.dat (country-files.com). Standard library only.

An extended copy of sr-results-viz's tools/dxcc.py `parse_cty`: it keeps each prefix's `(nn)` CQ zone override and
the exact `=CALL` entries (with their overrides) instead of dropping them.

Zone of a call, first that applies:
  1. an exact `=CALL` entry's `(nn)`;
  2. the longest matching prefix's `(nn)`;
  3. for the United States, Canada and Australia, the call area (`AREA_ZONE`), and for Asiatic Russia's 0 area the
     oblast letter after the digit (`RU0_OBLAST_ZONE`): the CT-format cty.dat gives every W prefix zone 5 (every VK
     prefix zone 30, every UA0 prefix but UA0T zone 17) and lists only exceptions (`=AA0BY(3)`), leaving the
     call-area default to the logging program, so it lives here;
  4. the entity's header zone.
An exact `=CALL` beats any prefix for the entity too. Portable forms follow the usual cty rules (see `split_call`).
"""
import re
from dataclasses import dataclass
from typing import NamedTuple
from functools import lru_cache
from pathlib import Path

REF = Path(__file__).resolve().parent / "ref"
CTY = REF / "cty-20261126.dat"

_ZONE = re.compile(r"\((\d+)\)")
_DROP = re.compile(r"\[[^\]]*\]|\{[^}]*\}|<[^>]*>|~[^~]*~")  # ITU zone, continent, lat/long, UTC overrides

# Suffixes that do not move a station: /P(ortable), /M(obile), /QRP, /A, /B, /R, /LH (lighthouse), /J, /AE, /AG, /KT.
IGNORED = {"P", "M", "QRP", "QRPP", "A", "B", "R", "LH", "J", "AE", "AG", "KT"}
NO_ZONE = {"MM", "AM"}  # maritime and aeronautical mobile: no entity, no zone

US, CANADA = "United States", "Canada"
# Default CQ zone by call area (digit), as contest loggers apply it; a digit not listed keeps the entity's zone.
# US: 1-4 -> 5, 5/8/9/0 -> 4, 6/7 -> 3. Canada: VE1 NS, VE2 QC, VE3 ON, VE4 MB, VE5 SK, VE6 AB, VE7 BC, VE8 NT, VE9 NB,
# VE0 (ships in Canadian waters) -> 2, as loggers do (cty.dat itself overrides VO2, VY0 and VY1); VE8: Yellowknife and
# the west of the NWT are zone 1. Australia: VK6 (Western Australia) and VK8 (Northern Territory) are zone 29, the
# rest 30.
AREA_ZONE = {
    US: {"1": 5, "2": 5, "3": 5, "4": 5, "5": 4, "6": 3, "7": 3, "8": 4, "9": 4, "0": 4},
    CANADA: {"1": 5, "2": 5, "3": 4, "4": 4, "5": 4, "6": 4, "7": 3, "8": 1, "9": 5, "0": 2},
    "Australia": {"6": 29, "8": 29},
}
# Asiatic Russia, call area 0: the oblast letter after the digit (RA0FF -> F, Sakhalin). Zone 18: Krasnoyarsk (A),
# Taymyr (B), Evenkia (H), Buryatia (O), Irkutsk (S), Ust-Orda (T), Chita (U), Aga (V), Khakassia (W); zone 19:
# Khabarovsk (C), Jewish AO (D), Sakhalin (F), Magadan (I), Amur (J), Chukotka (K), Primorye (L), Yakutia (Q),
# Koryakia (X), Kamchatka (Z); zone 23: Tuva (Y). Other letters keep the entity's zone.
RU0_OBLAST_ZONE = {**dict.fromkeys("ABHOSTUVW", 18), **dict.fromkeys("CDFIJKLQXZ", 19), "Y": 23}
# Map regions: a US call area's states (digit -> postal codes) and a Canadian call area's province.
US_AREA_STATES = {
    "1": "CT ME MA NH RI VT", "2": "NJ NY", "3": "DE DC MD PA", "4": "AL FL GA KY NC SC TN VA",
    "5": "AR LA MS NM OK TX", "6": "CA", "7": "AZ ID MT NV OR UT WA WY", "8": "MI OH WV", "9": "IL IN WI",
    "0": "CO IA KS MN MO NE ND SD",
}
CA_AREA_PROVINCE = {"1": "NS", "2": "QC", "3": "ON", "4": "MB", "5": "SK", "6": "AB", "7": "BC", "8": "NT", "9": "NB"}
CA_PREFIX_PROVINCE = {"VO1": "NL", "VO2": "NL", "VY0": "NU", "VY1": "YT", "VY2": "PE"}


@dataclass(frozen=True)
class Entity:
    name: str
    cq: int
    lon: float  # east-positive (cty.dat's header longitude is west-positive)
    lat: float
    primary: str


@dataclass(frozen=True)
class Hit:
    entity: Entity  # the DXCC entity
    cq: int
    region: str     # "US7" (call area), "CA:BC" (province) or "" (the entity itself)
    place: Entity   # whose cty.dat point places the call: a WAE-only entity (African Italy), else `entity`


def _token(tok: str):
    """'AA0BY(3)[6]' -> ('AA0BY', 3); '=K1ABC' -> ('=K1ABC', None)."""
    m = _ZONE.search(tok)
    return _ZONE.sub("", _DROP.sub("", tok)).strip(), int(m.group(1)) if m else None


class Tables(NamedTuple):
    """prefixes {prefix: (Entity, zone override or None)} and exact {CALL: (Entity, override or None)} for the DXCC
    entities; wae_prefixes and wae_exact, the same for the WAE-only `*` entities (African Italy IG9, zone 33), which
    are not DXCC entities: they fold into the DXCC entity the call resolves to but keep their zone and point."""
    prefixes: dict
    exact: dict
    wae_prefixes: dict
    wae_exact: dict


def parse_cty(text: str) -> Tables:
    """The lookup tables of a cty.dat. A prefix or call under several entities keeps the first in file order."""
    t = Tables({}, {}, {}, {})
    entity = None
    wae = False
    body = ""
    for line in text.splitlines():
        if not line.strip():
            continue
        if not line[0].isspace():
            f = [x.strip() for x in line.split(":")]
            if len(f) < 9:
                raise ValueError(f"bad cty header: {line!r}")
            wae = f[7].startswith("*")
            entity = Entity(f[0], int(f[1]), round(-float(f[5]), 2), round(float(f[4]), 2), f[7].lstrip("*"))
            body = ""
            continue
        body += line.strip()
        if not body.endswith(";"):
            continue
        for raw in [entity.primary] + body[:-1].split(","):
            tok, zone = _token(raw)
            if not tok:
                continue
            exact = tok.startswith("=")
            table = (t.wae_exact if exact else t.wae_prefixes) if wae else (t.exact if exact else t.prefixes)
            table.setdefault(tok.lstrip("="), (entity, zone))
        body = ""
    return t


@lru_cache(maxsize=1)
def _tables():
    return parse_cty(CTY.read_text())


def _longest(prefixes, s: str):
    for n in range(len(s), 0, -1):
        hit = prefixes.get(s[:n])
        if hit is not None:
            return s[:n], hit
    return None, None


_AREA = re.compile(r"(?<=[A-Z])\d")  # the call-area digit: the first digit after a letter (K5EM, 7N2JZT, 2E0AB)


def _area(s: str):
    """The call area digit, or None."""
    m = _AREA.search(s)
    return m.group(0) if m else None


def _with_area(s: str, digit: str) -> str:
    """s with its call area changed to digit (KT6TT, 7 -> KT7TT); a call with no area digit gets it appended."""
    m = _AREA.search(s)
    return s[:m.start()] + digit + s[m.end():] if m else s + digit


def split_call(call: str):
    """The parts of a call that may locate it: (lookup strings, exact-call candidates), or None for /MM and /AM.

    A suffix in IGNORED is dropped (K9PM/P -> K9PM). A bare digit changes the call area (KT6TT/7 -> KT7TT). Of two
    other parts the shorter is the prefix that decides the entity (DL/K1ABC -> DL, VE7VAK/W7 -> W7); parts of equal
    length are both returned, and lookup takes the one with the longer cty.dat prefix (K5EM/CE0Y -> CE0Y). A call
    with no slash, or whose slashes were all ignorable, also tries its exact entry."""
    call = call.strip().upper()
    parts = [p for p in call.split("/") if p]
    if not parts or any(p in NO_ZONE for p in parts[1:]):
        return None
    kept = [parts[0]] + [p for p in parts[1:] if p not in IGNORED]
    if len(kept) == 1:
        return (kept[0],), (call, kept[0])
    a, b = kept[0], kept[1]
    if b.isdigit() and len(b) == 1:
        return (_with_area(a, b),), (call,)
    if a.isdigit() and len(a) == 1:
        return (_with_area(b, a),), (call,)
    if len(a) == len(b):
        return (a, b), (call,)
    return ((a if len(a) < len(b) else b),), (call,)


def region_of(entity: Entity, s: str) -> str:
    """The map region of lookup string s: a US call area, a Canadian province, or '' (the entity)."""
    area = _area(s)
    if entity.name == US and area:
        return f"US{area}"
    if entity.name == CANADA:
        prov = CA_PREFIX_PROVINCE.get(s[:3]) or CA_AREA_PROVINCE.get(area or "")
        return f"CA:{prov}" if prov else ""
    return ""


def lookup(call: str, tables=None):
    """Hit(entity, CQ zone, region, place) for a call, or None (/MM, /AM, or no prefix matches)."""
    t = tables or _tables()
    split = split_call(call)
    if split is None:
        return None
    strings, candidates = split
    ex = next((t.exact[c] for c in candidates if c in t.exact), None)
    key, s = None, strings[0]
    if ex is None:
        # of equal-length parts, the one whose longest prefix is longer (the more specific location)
        matches = [(_longest(t.prefixes, x), x) for x in strings]
        (key, ex), s = max(matches, key=lambda m: len(m[0][0] or ""))
        if ex is None:
            return None
    entity, zone = ex
    region = region_of(entity, s)  # an exact entry is placed by its call area too (or the entity)
    # a WAE-only entity's exact call, or a WAE prefix longer than the DXCC one, sets the zone and the point (IG9)
    wae = next((t.wae_exact[c] for c in candidates if c in t.wae_exact), None)
    if wae is None and key is not None:
        wkey, wv = _longest(t.wae_prefixes, s)
        wae = wv if wkey and len(wkey) > len(key) else None
    if wae is not None:
        place, wz = wae
        return Hit(entity, wz or place.cq, region, place)
    return Hit(entity, zone if zone is not None else area_zone(entity, s), region, entity)


def area_zone(entity: Entity, s: str) -> int:
    """The call-area default zone of lookup string s (AREA_ZONE, RU0_OBLAST_ZONE), else the entity's zone."""
    area = _area(s)
    if entity.name == "Asiatic Russia" and area == "0":
        oblast = s[_AREA.search(s).end():][:1]  # the letter after the area digit (UA0Y.. is Tuva)
        return RU0_OBLAST_ZONE.get(oblast, entity.cq)
    return AREA_ZONE.get(entity.name, {}).get(area or "", entity.cq)
