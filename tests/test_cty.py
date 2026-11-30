# SPDX-License-Identifier: MIT
# Copyright (C) 2026 Justin McAllister K5EM
import pytest

from tools import cty

# A synthetic cty.dat: header fields are name, CQ, ITU, continent, lat, lon (west-positive), UTC offset, primary.
SYNTH = """\
Testland:                 14:  28:  EU:   50.00:   -10.00:    -1.0:  TL:
    TL,TM,TL5(15)[29],=TL1XYZ(16)[30],=TM/QQ1Q;
Otherland:                20:  39:  AS:   30.00:   -40.00:    -2.0:  OL:
    OL,OL9(21),=TL2ABC;
WAE only:                 15:  28:  EU:   40.00:   -15.00:    -1.0:  *TL0:
    TL0;
United States:            05:  08:  NA:   37.60:    91.87:     5.0:  K:
    K,N,W,=W7XX(4)[7];
Canada:                   05:  09:  NA:   44.35:    78.75:     5.0:  VE:
    VE,VY0(2)[4];
"""


@pytest.fixture(scope="module")
def synth():
    return cty.parse_cty(SYNTH)


def z(call, tables):
    h = cty.lookup(call, tables)
    return h and (h.entity.name, h.cq, h.region)


def test_parse_keeps_overrides_and_exact_calls(synth):
    prefixes, exact = synth.prefixes, synth.exact
    assert prefixes["TL5"][1] == 15 and prefixes["TL"][1] is None
    assert exact["TL1XYZ"][1] == 16 and exact["TL2ABC"][0].name == "Otherland"
    assert "TL0" not in prefixes and synth.wae_prefixes["TL0"][0].name == "WAE only"  # a `*` entity: its own table
    tl = prefixes["TL"][0]
    assert (tl.cq, tl.lon, tl.lat) == (14, 10.0, 50.0)  # longitude flipped to east-positive


def test_prefix_override_and_longest_prefix(synth):
    assert z("TL1AA", synth) == ("Testland", 14, "")
    assert z("TL5AA", synth) == ("Testland", 15, "")
    assert z("OL9ZZ", synth) == ("Otherland", 21, "")
    assert z("QQ1Q", synth) is None


def test_wae_entity_folds_into_its_dxcc_entity_but_keeps_its_zone_and_point(synth):
    h = cty.lookup("TL0AA", synth)
    assert (h.entity.name, h.cq, h.place.name, h.place.lat) == ("Testland", 15, "WAE only", 40.0)
    h = cty.lookup("TL1AA", synth)
    assert (h.cq, h.place.name) == (14, "Testland")


def test_exact_call_beats_prefix(synth):
    assert z("TL1XYZ", synth) == ("Testland", 16, "")
    assert z("TL2ABC", synth) == ("Otherland", 20, "")  # another entity's exact entry
    assert z("TL1XYZ/P", synth) == ("Testland", 16, "")  # an ignorable suffix keeps the home call's entry
    assert z("TM/QQ1Q", synth) == ("Testland", 14, "")  # a portable form listed as an exact call


def test_portable_forms(synth):
    assert z("OL/TL1AA", synth) == ("Otherland", 20, "")  # the shorter part is the prefix
    assert z("TL1AA/OL9", synth) == ("Otherland", 21, "")
    assert z("TL1AA/5", synth) == ("Testland", 15, "")  # a digit suffix changes the call area: TL5AA
    assert z("TL1XYZ/5", synth) == ("Testland", 15, "")  # and leaves the home call's exact entry
    assert z("TL1AA/P", synth) == z("TL1AA/QRP", synth) == ("Testland", 14, "")


def test_maritime_and_aeronautical_mobile_have_no_zone(synth):
    assert z("TL1AA/MM", synth) is None
    assert z("TL1AA/AM", synth) is None


def test_us_and_canada_call_areas(synth):
    assert z("K1AA", synth) == ("United States", 5, "US1")
    assert z("N5AA", synth) == ("United States", 4, "US5")
    assert z("W6AA", synth) == ("United States", 3, "US6")
    assert z("W0AA", synth) == ("United States", 4, "US0")
    assert z("W7XX", synth) == ("United States", 4, "US7")  # an exact (nn) beats the call area
    assert z("K1AA/7", synth) == ("United States", 3, "US7")
    assert z("VE/W6AA", synth) == ("Canada", 5, "")  # no call area in the prefix: the entity's zone
    assert z("VE7AA", synth) == ("Canada", 3, "CA:BC")
    assert z("VE3AA", synth) == ("Canada", 4, "CA:ON")
    assert z("VY0AA", synth) == ("Canada", 2, "CA:NU")  # a prefix (nn) beats the call area


def test_split_call():
    assert cty.split_call("7N2JZT/1")[0] == ("7N1JZT",)  # the call-area digit is the first digit after a letter
    assert cty.split_call("KT6TT/7")[0] == ("KT7TT",)
    assert cty.split_call("W3/OL7X")[0] == ("W3",)
    assert cty.split_call("K9PM/P")[0] == ("K9PM",)
    assert cty.split_call("K5EM/CE0Y")[0] == ("K5EM", "CE0Y")  # equal lengths: lookup decides
    assert cty.split_call("RA0LQ/MM") is None


def test_equal_length_parts_take_the_longer_prefix():
    h = cty.lookup("K5EM/CE0Y")
    assert (h.entity.name, h.cq) == ("Easter Island", 12)


@pytest.mark.parametrize("call, entity, zone", [
    ("DL1ABC", "Fed. Rep. of Germany", 14),
    ("JA1ABC", "Japan", 25),
    ("7N2JZT/1", "Japan", 25),
    ("VK6LW", "Australia", 29),       # the call-area rule: cty.dat gives every VK prefix zone 30
    ("VK2GR", "Australia", 30),
    ("KH6LC", "Hawaii", 31),
    ("KL7RA", "Alaska", 1),
    ("EA8AA", "Canary Islands", 33),
    ("FR/G3TXF", "Reunion Island", 39),
    ("HR5/F2JD", "Honduras", 7),
    ("W3/OL7X", "United States", 5),
    ("VE7VAK/W7", "United States", 3),
    ("K5EM", "United States", 3),     # =K5EM(3): a 5-area call in Washington
    ("VE7CC", "Canada", 3),
    ("VO2AC", "Canada", 2),           # VO2(2)
    ("RA0TA", "Asiatic Russia", 18),  # RA0T(18)
    ("RT0F", "Asiatic Russia", 19),   # the oblast rule: Sakhalin
    ("RW0CN", "Asiatic Russia", 19),  # Khabarovsk
    ("RW0A", "Asiatic Russia", 18),   # Krasnoyarsk
    ("UA0YAY", "Asiatic Russia", 23), # Tuva
    ("UA9AA", "Asiatic Russia", 17),  # not the 0 area: cty.dat as it is
    ("IG9ABC", "Italy", 33),          # WAE African Italy: Italy's entity, its own zone (and point)
    ("IT9ABC", "Italy", 15),
])
def test_real_cty(call, entity, zone):
    h = cty.lookup(call)
    assert (h.entity.name, h.cq) == (entity, zone)


def test_real_cty_mm_and_unknown():
    assert cty.lookup("RA0LQ/MM") is None
    assert cty.lookup("QQ1Q") is None
