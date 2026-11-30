#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (C) 2026 Justin McAllister K5EM
"""Ask cwlocate for the cached location of every heard call and keep the answers in tools/ref/locate_points.json.

    python3 tools/locate_points.py --csv data/cqww-cw-2026-spots.csv [--cwlocate 127.0.0.1:7370] [--refresh]

cwlocate looked the calls up as the contest went on, so this only reads its cache: each `locate` carries the history
report a cwskimviz page sends when it asks about a call (`ASKED` in cwskimviz's locate_cache.py: days 0, hours 0, not
confirmed). cwlocate answers that from its cache and never spends QRZ on it; at most it offers a plain US call it has
no row for to its paced FCC backlog (a local licence store), and pushes that answer later. Protocol v1 (NDJSON over
TCP), the message shapes as in cwskimviz's locate_protocol.py; the client is adapted from sr-results-viz's. A re-run
asks for the calls not answered yet: those not in the file and those cwlocate had no answer for (a paced FCC lookup
may have placed them since); --refresh asks for every call.
"""
import argparse
import json
import math
import select
import socket
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tools import build_data  # noqa: E402

PROTO = 1
CLIENT = "cq-ww-skimviz/0.1.0"
MAX_LINE = 16384
CACHE_ONLY = {"history": {"days": 0, "hours": 0, "confirmed": False}}  # the `seen` report a cwskimviz page sends
RATE_S = 0.05             # at most ~20 locates a second, the pace cwlocate allows a client
WAIT_S = 20.0             # for pushed answers, after the last reply
HELLO_TIMEOUT_S = 10.0
PRECISIONS = ("station", "region", "country")
UNKNOWN_REASONS = ("pending", "insufficient", "none")
KEEP = ("land", "dxcc", "state", "portable")  # the answer fields kept besides the point


class ProtocolError(Exception):
    pass


def encode(msg: dict) -> bytes:
    return json.dumps(msg, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode() + b"\n"


def _finite(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def decode(line: bytes) -> dict:
    """One reply line; raises ProtocolError on a malformed one."""
    try:
        msg = json.loads(line.rstrip(b"\r\n").decode("utf-8"))
    except ValueError as exc:
        raise ProtocolError("bad-request") from exc
    if not isinstance(msg, dict) or not isinstance(msg.get("op"), str):
        raise ProtocolError("bad-request")
    op = msg["op"]
    if op == "answer" and not (isinstance(msg.get("call"), str) and _finite(msg.get("lat")) and _finite(msg.get("lon"))
                               and msg.get("precision") in PRECISIONS and isinstance(msg.get("source"), str)):
        raise ProtocolError("bad-reply")
    if op == "unknown" and not (isinstance(msg.get("call"), str) and msg.get("reason") in UNKNOWN_REASONS):
        raise ProtocolError("bad-reply")
    return msg


def classify(msg: dict) -> dict:
    """The cache entry for an answer ({lat, lon, precision, source, ...}: the point to 0.1 degree, about 10 km, which
    is all the map needs) or an unknown ({miss: reason})."""
    if msg["op"] == "answer":
        entry = {"lat": round(msg["lat"], 1), "lon": round(msg["lon"], 1), "precision": msg["precision"],
                 "source": msg["source"]}
        entry.update({k: msg[k] for k in KEEP if k in msg and isinstance(msg[k], (str, bool, int))})
        return entry
    return {"miss": msg["reason"]}


def heard_calls(csv_path) -> list:
    """The calls of the spots the build keeps (confirmed and unverified, contest bands, with a zone), sorted."""
    kept, _ = build_data.select(build_data.read_spots(csv_path))
    return sorted({spot.call for spot in kept})


def ask(host: str, port: int, calls, rate_s=RATE_S, wait_s=WAIT_S, mono=time.monotonic) -> dict:
    """{call: entry} for the calls cwlocate answered. A later push (an answer after an unknown) replaces the entry."""
    out, buf = {}, b""
    with socket.create_connection((host, port), timeout=5.0) as sock:
        def lines(timeout):
            nonlocal buf
            r, _, _ = select.select([sock], [], [], max(0.0, timeout))
            if not r:
                return []
            data = sock.recv(65536)
            if not data:
                raise ConnectionError("closed by the service")
            buf += data
            *done, buf = buf.split(b"\n")
            if len(buf) >= MAX_LINE:
                raise ProtocolError("line-too-long")
            return [decode(l) for l in done if l.strip()]

        def handle(m):
            if m["op"] in ("answer", "unknown"):
                if not (m["op"] == "unknown" and m["call"] in out and "miss" not in out[m["call"]]):
                    out[m["call"]] = classify(m)
                return True
            if m["op"] == "ping":
                sock.sendall(encode({"op": "pong", "id": m.get("id")}))
            elif m["op"] == "error" and m.get("fatal"):
                raise ProtocolError(f"refused ({m.get('code')})")
            elif m["op"] == "hello" and m.get("proto") != PROTO:
                raise ProtocolError(f"service speaks proto {m.get('proto')}")
            return False

        sock.sendall(encode({"op": "hello", "proto": PROTO, "client": CLIENT, "name": "cq-ww-skimviz"}))
        deadline = mono() + HELLO_TIMEOUT_S
        ops = set()
        while not {"hello", "status"} <= ops:
            if mono() > deadline:
                raise ConnectionError("no hello/status from the service")
            for m in lines(deadline - mono()):
                ops.add(m["op"])
                handle(m)
        last = mono()
        for i, call in enumerate(calls):
            sock.sendall(encode({"op": "locate", "call": call, "seen": CACHE_ONLY}))
            end = mono() + rate_s
            while mono() < end:
                for m in lines(end - mono()):
                    if handle(m):
                        last = mono()
            if (i + 1) % 500 == 0:
                sys.stderr.write(f"  {i + 1}/{len(calls)} asked, {len(out)} replies\n")
        last = max(last, mono())  # pushes may follow the last request: wait wait_s after it, or after the last reply
        while mono() - last < wait_s:
            for m in lines(1.0):
                if handle(m):
                    last = mono()
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--csv", required=True)
    ap.add_argument("--cwlocate", default="127.0.0.1:7370")
    ap.add_argument("--points", default=str(build_data.DEFAULT_POINTS), help="the answers file (read and updated)")
    ap.add_argument("--refresh", action="store_true", help="ask again for calls already in the file")
    a = ap.parse_args(argv)
    cache_path = Path(a.points)
    cache = build_data.load_points(cache_path)
    calls = heard_calls(a.csv)
    todo = [c for c in calls if a.refresh or "lat" not in cache.get(c, {})]
    sys.stderr.write(f"{len(calls)} heard calls, {len(todo)} to ask\n")
    host, _, port = a.cwlocate.rpartition(":")
    fetched = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    try:
        got = ask(host or "127.0.0.1", int(port), todo)
    except (OSError, ConnectionError, ProtocolError) as exc:
        sys.stderr.write(f"cwlocate {a.cwlocate}: {exc}\n")
        return 2
    for call, entry in got.items():
        cache[call] = {**entry, "fetched": fetched}
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps(cache, sort_keys=True, indent=1) + "\n")
    heard = set(calls)
    c = Counter(e.get("precision") or f"miss:{e['miss']}" for k, e in cache.items() if k in heard)
    sys.stderr.write(f"answers this run: {len(got)} of {len(todo)}; the file for this CSV: {dict(sorted(c.items()))}, "
                     f"{sum(1 for k in calls if k not in cache)} never answered\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
