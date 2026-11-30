# Map geodata

All files are pinned by sha256 in `tools/fetch_assets.py` and checked by `tests/test_assets.py`.

- `countries-50m-2.0.2.json`: `world-atlas` 2.0.2 `countries-50m.json` (TopoJSON, objects `land` and `countries`). world-atlas is ISC licensed (its notice is served beside it, `site/geo/world-atlas-2.0.2.LICENSE`) and derived from Natural Earth (public domain).
- `lakes-50m-v5.1.2.json`: built from Natural Earth v5.1.2 `ne_50m_lakes` (public domain): `scalerank <= 3` plus the five Great Lakes, coordinates rounded to 0.01, only `name`.
- `admin1-us-ca.json`: built from Natural Earth v5.1.2 `ne_50m_admin_1_states_provinces` (public domain), `adm0_a3` in {USA, CAN}, coordinates rounded to 0.01, exterior rings rewound clockwise. Properties: `code` (NE `postal`; all required US and Canadian codes match, no remapping), `name`, `country`, `lon`/`lat` (NE label point).
- `glaciers-110m-v5.1.2.json`: built from Natural Earth v5.1.2 `ne_110m_glaciated_areas` (public domain), geometry only, coordinates rounded to 0.01, exterior rings rewound clockwise: the light theme's land-cover hint.
