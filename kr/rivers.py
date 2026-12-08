"""Extract named rivers from the OpenStreetMap South Korea extract → data/interim/rivers.json.

A river is an OSM `waterway=river` relation (its member ways), or, for named river ways in no relation, one connected
chain of same-named ways. Rivers shorter than MIN_KM are dropped; the rest get a rank by length (1 = biggest, as
usaciv's Natural Earth scalerank), which sets the drawn width.

Run: .venv/Scripts/python kr/rivers.py
"""
from __future__ import annotations

import json
import math
import sys
from collections import Counter, defaultdict
from pathlib import Path

import osmium

ROOT = Path(__file__).resolve().parent.parent
PBF = ROOT / "data" / "raw" / "south-korea-latest.osm.pbf"
OUT = ROOT / "data" / "interim" / "rivers.json"
MIN_KM = 30.0
sys.stdout.reconfigure(encoding="utf-8")


def ko_name(tags) -> str:
    """Korean name: name:ko, else name; "림진강/임진강" (North/South spellings) → the South Korean one."""
    n = tags.get("name:ko") or tags.get("name") or ""
    return n.split("/")[-1].strip()


# Width class by river system rather than length for the big rivers (the Han's named main stem is only ~110 km,
# from the Namhan/Bukhan confluence, but it is the widest river on the map).
RANK_OVERRIDE = {"한강": 2, "낙동강": 3, "금강": 3, "남한강": 3, "북한강": 4, "임진강": 4, "섬진강": 4, "영산강": 4}


def rank_for(km: float, name: str = "") -> int:
    if name in RANK_OVERRIDE:
        return RANK_OVERRIDE[name]
    return 3 if km >= 300 else 4 if km >= 150 else 5 if km >= 80 else 6 if km >= 45 else 7


def seg_km(a, b) -> float:
    (lon1, lat1), (lon2, lat2) = a, b
    k = math.cos(math.radians((lat1 + lat2) / 2))
    return 111.2 * math.hypot((lon2 - lon1) * k, lat2 - lat1)


def line_km(pts) -> float:
    return sum(seg_km(a, b) for a, b in zip(pts, pts[1:]))


class Rels(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.rels = {}  # rel id -> (name, [way ids])

    def relation(self, r):
        if r.tags.get("waterway") == "river" or (r.tags.get("type") == "waterway" and r.tags.get("waterway") == "river"):
            ways = [m.ref for m in r.members if m.type == "w" and m.role in ("", "main_stream", "main")]
            if ways:
                self.rels[r.id] = (ko_name(r.tags), ways)


class Ways(osmium.SimpleHandler):
    def __init__(self, wanted: set[int]):
        super().__init__()
        self.wanted = wanted
        self.ways = {}  # id -> (name, [(lon, lat)])

    def way(self, w):
        if w.tags.get("waterway") != "river" and w.id not in self.wanted:
            return
        try:
            pts = [(n.lon, n.lat) for n in w.nodes]
        except osmium.InvalidLocationError:
            pts = [(n.lon, n.lat) for n in w.nodes if n.location.valid()]
        if len(pts) >= 2:
            self.ways[w.id] = (ko_name(w.tags), pts)


def join(lines, tol=1e-6):
    """Greedily join polylines whose ends coincide (OSM ways share end nodes)."""
    lines = [list(l) for l in lines]
    ends = True
    while ends:
        ends = False
        by_end = defaultdict(list)
        for k, l in enumerate(lines):
            if l:
                by_end[l[0]].append(k)
                by_end[l[-1]].append(k)
        for k, l in enumerate(lines):
            if not l:
                continue
            for j in by_end.get(l[-1], []) + by_end.get(l[0], []):
                if j == k or not lines[j]:
                    continue
                m = lines[j]
                if l[-1] == m[0]:
                    lines[k] = l + m[1:]
                elif l[-1] == m[-1]:
                    lines[k] = l + m[::-1][1:]
                elif l[0] == m[-1]:
                    lines[k] = m + l[1:]
                elif l[0] == m[0]:
                    lines[k] = m[::-1] + l[1:]
                else:
                    continue
                lines[j] = []
                ends = True
                break
            if ends:
                break
    return [l for l in lines if len(l) >= 2]


def main():
    print(f"reading relations from {PBF.name}")
    rh = Rels()
    rh.apply_file(str(PBF))
    wanted = {w for _, ws in rh.rels.values() for w in ws}
    print(f"  {len(rh.rels)} river relations, {len(wanted)} member ways")
    print("reading ways (with node locations)")
    wh = Ways(wanted)
    wh.apply_file(str(PBF), locations=True, idx="flex_mem")
    print(f"  {len(wh.ways)} river ways")

    rivers = []
    used = set()
    for rid, (name, ws) in rh.rels.items():
        lines = [wh.ways[w][1] for w in ws if w in wh.ways]
        used.update(ws)
        if not lines:
            continue
        if not any("가" <= ch <= "힣" for ch in name):  # e.g. "Namgang": take the member ways' Korean name
            ko = Counter(wh.ways[w][0] for w in ws if w in wh.ways and any("가" <= ch <= "힣" for ch in wh.ways[w][0]))
            name = ko.most_common(1)[0][0] if ko else name
        km = sum(line_km(l) for l in lines)
        if km >= MIN_KM and name:
            rivers.append({"name": name, "km": round(km, 1), "osm": f"relation/{rid}", "lines": join(lines)})
    # named river ways outside any relation: one river per connected same-name chain
    by_name = defaultdict(list)
    for wid, (name, pts) in wh.ways.items():
        if wid not in used and name:
            by_name[name].append(pts)
    for name, lines in by_name.items():
        for chain in join(lines):
            km = line_km(chain)
            if km >= MIN_KM:
                rivers.append({"name": name, "km": round(km, 1), "osm": "ways", "lines": [chain]})
    # the same river can appear both ways (relation + stray chain): keep the longer per name when they touch
    rivers.sort(key=lambda r: -r["km"])
    for r in rivers:
        r["rank"] = rank_for(r["km"], r["name"])
        r["lines"] = [[(round(x, 5), round(y, 5)) for x, y in l] for l in r["lines"]]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    json.dump({"source": "OpenStreetMap (Geofabrik south-korea extract), ODbL", "min_km": MIN_KM, "rivers": rivers},
              open(OUT, "w", encoding="utf-8"), ensure_ascii=False)
    print(f"  {len(rivers)} rivers ≥ {MIN_KM:g} km → {OUT}")
    print("  " + ", ".join(f"{r['name']} {r['km']:.0f}km(r{r['rank']})" for r in rivers[:30]))


if __name__ == "__main__":
    main()
