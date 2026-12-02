# K5EM's skimmers in CQ WW CW 2026

Live: https://poynting.github.io/cqwwcw-2026/

A d3-based map that replays the calls the CW skimmers at K5EM heard during CQ WW CW 2026, from Saturday 2026-11-28 00:00Z to Monday 2026-11-30 00:00Z (48 hours). 

Spots show as a line from K5EM in Seattle, WA to the heard station.  The azimuthal view (centred on K5EM) fits every station heard; on the globe, a tip over the Azi button points to it on Sunday at 03Z, as the European spots trail off.

Click a band to filter the map, select the antenna in the lower left (wider screens) to see the difference between my 40m vertical and 40m EFHW. 

Keyboard control: Space plays, the arrows step 30 minutes; with the map focused the arrows pan and + and - zoom.

## The data

The source is all of the spots received by four skimmers running on the same two [PDSDR](https://pavel-demin.github.io/qmtech-xc7z020-notes/) radios. CWSkimmer and my local bespoke skimmer software run side-by-side on two antennas, my 40m full size vertical with 2 elevated radials, and my low 40m EFHW. Both are on my small and noisy city lot near the University of Washington in Seattle.

| Spot type                                           | Num. spots |
| --------------------------------------------------- | ---------- |
| Confirmed by RBN data (drawn by default)            | 341,496    |
| Unverified (behind the toggle, no RBN confirmation) | 43,960     |

With confirmed spots only, the four skimmers heard **39 of the 40 CQ zones** (zone 34 was not confirmed) and 160 DXCC entities. 

## URL Parameters:

| Param        | Values                                                                 | Default |
| ------------ | ---------------------------------------------------------------------- | ------- |
| `ant`        | `all`, `vert` (40m Vertical), `efhw` (40m EFHW)                        | `all`   |
| `unverified` | `0`, `1` (also show unverified spots)                                  | `0`     |
| `band`       | a band in the data, `80m` to `10m` (filter)                            | all     |
| `speed`      | replay length for the 48 hours: `1m`, `2m`, `5m`, `10m`                | `2m`    |
| `loop`       | `0`, `1`                                                               | `1`     |
| `autoplay`   | `0`, `1` (off for reduced motion)                                      | `1`     |
| `fade`       | 1-30 (contest minutes a line takes to fade; dots twice that, fills 3x) | `15`    |
| `proj`       | `globe`, `azi`, `merc`                                                 | `globe` |
| `grid`       | `0`, `1`                                                               | `1`     |
| `theme`      | `light`, `dark`                                                        | system  |
| `efill`      | `0` turns the fills off                                                | on      |
| `t`          | ISO UTC start time (debug)                                             | start   |
| `perf`       | `1` (frame stats on `window.__replay`)                                 | off     |

## License

MIT (`LICENSE`), copyright 2026 Justin McAllister K5EM. d3 and topojson-client (`site/vendor/`) and world-atlas (`site/geo/`) are ISC licensed; their notices are served beside them. Natural Earth data is public domain.
