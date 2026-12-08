"""Build the Korea map data (world/cities/states/nation/sources.json) in the usaciv data contract.

Reuses Karpathy's usaciv pipeline (MIT, vendor/usaciv) for the hex grid, ownership rules, relief and land-cover
classification and label placement. Korea-specific inputs come from kr/fetch.py (data/raw/).

Map units: usaciv's renderer is tuned for 25-unit hexes ("map km" in its docs). We keep that, and scale the map so one
hex has a real radius of HEX_REAL_KM: 1 map unit = 1 / UNITS_PER_KM real km. Real-world figures (areas, densities)
are computed in real km here, never from map units.

Run:  .venv/Scripts/python kr/build.py     → site_kr/ (a copy of vendor/usaciv/web with Korean data)
"""
from __future__ import annotations

import json
import math
import shutil
import sys
import zipfile
from collections import Counter
from pathlib import Path

import numpy as np
import shapely
from shapely.geometry import box, shape

ROOT = Path(__file__).resolve().parent.parent
VENDOR = ROOT / "vendor" / "usaciv"
RAW = ROOT / "data" / "raw"
SITE = ROOT / "site_kr"
sys.path.insert(0, str(VENDOR))
sys.path.insert(0, str(ROOT / "kr"))

from pipeline.core.hexgrid import SQRT3, HexGrid  # noqa: E402
from pipeline.build import world as usw  # noqa: E402  (rules, tables, helpers)
from pipeline.build.states import label_anchor  # noqa: E402
from pipeline.build.cities import nearest_land, free_cell  # noqa: E402
from pipeline.build.lenses import LAND_LENSES, DOMAIN_NOTE, percentile_domain  # noqa: E402
import econ  # noqa: E402
import kosis  # noqa: E402

sys.stdout.reconfigure(encoding="utf-8")

# --- map geometry ----------------------------------------------------------------------------------------------------
HEX_RADIUS = 25.0  # map units (what the renderer is tuned for)
HEX_REAL_KM = 4.0  # real radius of a hex: ~41.6 km² each
UNITS_PER_KM = HEX_RADIUS / HEX_REAL_KM
MARGIN = 200.0  # map units (= 32 km)
R_EARTH_KM = 6371.0088
LONLAT_WINDOW = (123.0, 32.0, 133.0, 40.0)  # clip for neighbour outlines

# --- relief thresholds -----------------------------------------------------------------------------------------------
# usaciv's 85 m / 260 m std thresholds are for 25 km hexes sampled every ~9 km. Our hexes are 4 km with ETOPO 15"
# (~450 m) samples, so local spread is smaller; these thresholds are calibrated for that (see the relief note).
HILLS_STD = 45.0
# Kept as land whatever the majority rule says: (name, lon, lat, 시도 code, 시군구 code).
FORCED_ISLANDS = [("독도", 131.8672, 37.2410, "47", "47940")]
MOUNTAINS_STD = 120.0

# Places whose terrain class is not in doubt, to check the thresholds: (label, lon, lat, acceptable classes).
RELIEF_CHECKPOINTS = [
    ("김제평야", 126.88, 35.80, ("flat",)), ("나주평야", 126.72, 35.02, ("flat",)), ("김포평야", 126.68, 37.64, ("flat",)),
    ("강남", 127.04, 37.50, ("flat",)), ("대구 도심", 128.60, 35.87, ("flat",)), ("평택", 127.09, 36.99, ("flat",)),
    ("논산", 127.10, 36.19, ("flat",)), ("경주 시내", 129.22, 35.84, ("flat", "hills")),
    ("설악산 대청봉", 128.465, 38.119, ("mountains",)), ("지리산 천왕봉", 127.731, 35.337, ("mountains",)),
    ("태백산", 128.916, 37.095, ("mountains",)), ("소백산", 128.485, 36.957, ("mountains",)),
    ("오대산", 128.543, 37.794, ("mountains",)), ("덕유산", 127.746, 35.860, ("mountains",)),
    ("가야산", 128.118, 35.823, ("mountains",)), ("속리산", 127.870, 36.543, ("mountains", "hills")),
    ("한라산", 126.533, 33.362, ("mountains", "hills")), ("북한산", 126.978, 37.659, ("hills", "mountains")),
    ("대관령", 128.75, 37.69, ("hills", "mountains")), ("충주 시내", 127.93, 36.99, ("flat", "hills")),
]

WATER, FOREIGN = usw.WATER, usw.FOREIGN
LAND, OCEAN, COAST, LAKE = usw.LAND, usw.OCEAN, usw.COAST, usw.LAKE
FLAT, HILLS, MOUNTAINS = usw.FLAT, usw.HILLS, usw.MOUNTAINS

# 시도: short label (abbr) for the map. Codes from the boundary file (SGIS); 12 = 전남광주통합특별시.
SIDO_ABBR = {
    "11": "서울", "12": "전남광주", "26": "부산", "27": "대구", "28": "인천", "30": "대전", "31": "울산", "36": "세종",
    "41": "경기", "43": "충북", "44": "충남", "47": "경북", "48": "경남", "50": "제주", "51": "강원", "52": "전북",
}
METRO_SIDO = {"11", "26", "27", "28", "30", "31", "36"}  # one city = the whole 시도
# GeoNames admin1 code → SGIS 시도 code (GeoNames still lists 광주 18 and 전남 16 separately).
GN_ADMIN1 = {"11": "11", "10": "26", "15": "27", "12": "28", "19": "30", "21": "31", "22": "36", "13": "41", "05": "43",
             "17": "44", "14": "47", "20": "48", "01": "50", "06": "51", "03": "52", "18": "12", "16": "12"}
RIVER_KO = {"Han": "한강", "Nakdong": "낙동강", "Namhan": "남한강", "Bukhan": "북한강", "Geum": "금강", "Imjin": "임진강",
            "Yalu": "압록강", "Tumen": "두만강", "Taedong": "대동강"}
CITY_MIN_POP = 50_000


# --- projection --------------------------------------------------------------------------------------------------------
class KoreaAlbers:
    """Spherical Albers equal-area for Korea (standard parallels 34° and 38°), vectorised, scaled to map units."""

    def __init__(self, lat1=34.0, lat2=38.0, lat0=36.0, lon0=127.5):
        p1, p2, p0 = map(math.radians, (lat1, lat2, lat0))
        self.lon0 = math.radians(lon0)
        self.n = (math.sin(p1) + math.sin(p2)) / 2
        self.c = math.cos(p1) ** 2 + 2 * self.n * math.sin(p1)
        self.rho0 = R_EARTH_KM * math.sqrt(self.c - 2 * self.n * math.sin(p0)) / self.n
        self.min_x = 0.0
        self.max_y = 0.0

    def km(self, lon, lat):
        lon, lat = np.asarray(lon, float), np.asarray(lat, float)
        rho = R_EARTH_KM * np.sqrt(self.c - 2 * self.n * np.sin(np.radians(lat))) / self.n
        th = self.n * (np.radians(lon) - self.lon0)
        return rho * np.sin(th), self.rho0 - rho * np.cos(th)

    def fit(self, lon, lat):
        x, y = self.km(lon, lat)
        self.min_x, self.max_y = float(x.min()) * UNITS_PER_KM, float(y.max()) * UNITS_PER_KM
        return (float(x.max() - x.min()) * UNITS_PER_KM + 2 * MARGIN, float(y.max() - y.min()) * UNITS_PER_KM + 2 * MARGIN)

    def __call__(self, lon, lat):
        """lon/lat → map units (origin top-left, y down)."""
        x, y = self.km(lon, lat)
        return x * UNITS_PER_KM - self.min_x + MARGIN, self.max_y - y * UNITS_PER_KM + MARGIN

    def inverse(self, X, Y):
        x = (np.asarray(X, float) + self.min_x - MARGIN) / UNITS_PER_KM
        y = (self.max_y + MARGIN - np.asarray(Y, float)) / UNITS_PER_KM
        dy = self.rho0 - y
        rho = np.hypot(x, dy)
        th = np.arctan2(x, dy)
        s = (self.c - (rho * self.n / R_EARTH_KM) ** 2) / (2 * self.n)
        return np.degrees(self.lon0 + th / self.n), np.degrees(np.arcsin(np.clip(s, -1, 1)))

    def geom(self, g):
        return shapely.transform(g, lambda a: np.column_stack(self(a[:, 0], a[:, 1])))


def cells_at(grid: HexGrid, x, y):
    """Vectorised HexGrid.cell_at (pointy-top, odd-r); -1 outside."""
    q = (SQRT3 / 3 * x - y / 3) / grid.radius
    r = (2 / 3 * y) / grid.radius
    cx, cz = q, r
    cy = -cx - cz
    rx, ry, rz = np.floor(cx + 0.5), np.floor(cy + 0.5), np.floor(cz + 0.5)
    dx, dy, dz = np.abs(rx - cx), np.abs(ry - cy), np.abs(rz - cz)
    m1 = (dx > dy) & (dx > dz)
    rx = np.where(m1, -ry - rz, rx)
    m2 = ~m1 & (dy <= dz)
    rz = np.where(m2, -rx - ry, rz)
    row = rz.astype(np.int64)
    col = rx.astype(np.int64) + (row - (row & 1)) // 2
    ok = (col >= 0) & (col < grid.cols) & (row >= 0) & (row < grid.rows)
    return np.where(ok, row * grid.cols + col, -1)


# --- inputs -------------------------------------------------------------------------------------------------------------
def load_dongs():
    g = json.load(open(RAW / "admdong.geojson", encoding="utf-8"))
    out = []
    for f in g["features"]:
        p = f["properties"]
        out.append({"sido": p["sido"], "sidonm": p["sidonm"], "sgg": p["sgg"], "sggnm": p["sggnm"],
                    "geom": shape(f["geometry"])})
    return out


def load_ne(name, keep=lambda p: True):
    g = json.load(open(RAW / f"{name}.geojson", encoding="utf-8"))
    win = box(*LONLAT_WINDOW)
    out = []
    for f in g["features"]:
        if not f["geometry"] or not keep(f["properties"]):
            continue
        geom = shape(f["geometry"])
        if not geom.intersects(win):
            continue
        out.append((f["properties"], geom.intersection(win)))
    return out


def load_geonames():
    rows = [l.split("\t") for l in zipfile.ZipFile(RAW / "KR.zip").read("KR.txt").decode("utf-8").splitlines()]
    return rows


# --- build --------------------------------------------------------------------------------------------------------------
def build_world(proj: KoreaAlbers, dongs, sidos, sggs):
    grid_w, grid_h = proj.width, proj.height
    grid = HexGrid.covering(grid_w, grid_h, HEX_RADIUS)
    print(f"  grid {grid.cols}x{grid.rows} = {grid.size} hexes, radius {HEX_REAL_KM:g} km real ({HEX_RADIUS:g} map units)")
    n = grid.size
    cols = np.arange(n) % grid.cols
    rows_ = np.arange(n) // grid.cols
    cxs = SQRT3 * HEX_RADIUS * (cols + 0.5 * (rows_ & 1))
    cys = 1.5 * HEX_RADIUS * rows_

    # Polygons in map units.
    sido_index = {s: k for k, s in enumerate(sidos)}
    sgg_index = {s: k for k, s in enumerate(sggs)}
    dong_geoms = [proj.geom(d["geom"]) for d in dongs]
    dong_sido = np.array([sido_index[d["sido"]] for d in dongs])
    dong_sgg = np.array([sgg_index[d["sgg"]] for d in dongs])
    foreign = [proj.geom(g) for p, g in load_ne("ne_10m_admin_0_countries", lambda p: p.get("ADM0_A3") != "KOR")]
    lakes = [proj.geom(g) for p, g in load_ne("ne_10m_lakes")]
    print(f"  {len(dong_geoms)} 행정동 polygons, {len(foreign)} neighbour countries, {len(lakes)} lakes in the window")
    t_dong, t_for = shapely.STRtree(dong_geoms), shapely.STRtree(foreign)
    t_lake = shapely.STRtree(lakes) if lakes else None

    # 7 sample points per hex: centre + 60% of the way to each corner (as usaciv).
    offs = [(0.0, 0.0)] + [(0.6 * HEX_RADIUS * math.cos(math.radians(60 * k - 30)),
                            0.6 * HEX_RADIUS * math.sin(math.radians(60 * k - 30))) for k in range(6)]
    px = (cxs[:, None] + np.array([o[0] for o in offs])[None, :]).ravel()
    py = (cys[:, None] + np.array([o[1] for o in offs])[None, :]).ravel()
    pts = shapely.points(px, py)

    def hit(tree, m):
        out = np.full(len(pts), -1, dtype=np.int64)
        if tree is None:
            return out
        a, b = tree.query(pts, predicate="within")
        out[a] = b
        return out

    hit_lake, hit_dong, hit_for = hit(t_lake, len(lakes)), hit(t_dong, len(dong_geoms)), hit(t_for, len(foreign))
    # kind codes: >=0 sido index, -2 foreign, -10 lake, -11 sea
    kind = np.full(len(pts), -11, dtype=np.int64)
    kind[hit_for >= 0] = FOREIGN
    kind[hit_dong >= 0] = dong_sido[hit_dong[hit_dong >= 0]]
    kind[hit_lake >= 0] = -10
    kind = kind.reshape(n, 7)
    smp_sgg = np.where(hit_dong >= 0, dong_sgg[np.maximum(hit_dong, 0)], -1).reshape(n, 7)

    # Elevation samples (ETOPO 2022 15") → per-hex statistics.
    e = np.load(RAW / "etopo15s.npz")
    lon_g, lat_g = np.meshgrid(e["lon"], e["lat"])
    ex, ey = proj(lon_g.ravel(), lat_g.ravel())
    alt = e["z"].ravel().astype(np.float64)
    ci = cells_at(grid, ex, ey)
    ok = ci >= 0
    ci, alt = ci[ok], alt[ok]
    landm = alt >= usw.LAND_MIN_ALT_M
    cnt_all = np.bincount(ci, minlength=n)
    sum_all = np.bincount(ci, alt, minlength=n)
    cnt_land = np.bincount(ci[landm], minlength=n)
    sum_land = np.bincount(ci[landm], alt[landm], minlength=n)
    sq_land = np.bincount(ci[landm], alt[landm] ** 2, minlength=n)
    sq_all = np.bincount(ci, alt ** 2, minlength=n)
    below = alt < 0
    below_n = np.bincount(ci[below], minlength=n)
    below_sum = np.bincount(ci[below], alt[below], minlength=n)
    order = np.argsort(ci[landm], kind="stable")
    land_ci, land_alt = ci[landm][order], alt[landm][order]
    bounds = np.searchsorted(land_ci, np.arange(n + 1))
    samples_land = [land_alt[bounds[i]:bounds[i + 1]].tolist() for i in range(n)]
    print(f"  ETOPO: {len(alt)} samples on the grid, ~{np.median(cnt_all[cnt_all > 0]):.0f} per hex")

    def mean_std(c, s, q, i):
        if not c[i]:
            return None, None
        m = s[i] / c[i]
        return m, math.sqrt(max(0.0, q[i] / c[i] - m * m))

    def m_all(i):
        return sum_all[i] / cnt_all[i] if cnt_all[i] else None

    def sea_share(i):
        return below_n[i] / cnt_all[i] if cnt_all[i] else 0.0

    # Ownership: usaciv's majority-of-7 rule.
    owner = [WATER] * n
    water = [OCEAN] * n
    for i in range(n):
        ks = kind[i].tolist()
        land = [k for k in ks if k >= 0 or k == FOREIGN]
        ma = m_all(i)
        tidal = ks[0] == -11 and ma is not None and (ma <= 0 or sea_share(i) >= usw.TIDAL_SEA_SHARE)
        if len(land) * 2 > 7 and not tidal:
            kr = [k for k in land if k >= 0]
            nf = len(land) - len(kr)
            if len(kr) > nf or (len(kr) == nf and ks[0] != FOREIGN):
                owner[i] = usw.majority(kr, ks[0])
            else:
                owner[i] = FOREIGN
            water[i] = LAND
        else:
            wet = ["lake" if k == -10 else "sea" for k in ks if k < 0 and k != FOREIGN]
            above = ma is not None and ma > 0
            c0 = "lake" if ks[0] == -10 else "sea"
            lakeish = "lake" in wet and (above or usw.majority(wet, c0 if c0 in wet else "lake") == "lake")
            water[i] = LAKE if lakeish else OCEAN

    # Sliver fix (DMZ: SGIS and Natural Earth outlines don't meet).
    slivers = []
    for i in range(n):
        if water[i] != OCEAN:
            continue
        ma = m_all(i)
        nb = [owner[j] for j in grid.neighbours(i) if water[j] == LAND]
        border = FOREIGN in nb and any(o >= 0 for o in nb)
        if ma is not None and ma > 0 and sea_share(i) < usw.TIDAL_SEA_SHARE and (len(nb) >= 4 or border):
            slivers.append((i, Counter(nb).most_common(1)[0][0]))
    for i, o in slivers:
        owner[i], water[i] = o, LAND

    # 독도: far smaller than a hex (0.19 km²), so the majority rule drops it; it is kept as a land hex by exception.
    forced = []
    for name, lon, lat, sido, sgg in FORCED_ISLANDS:
        X, Y = proj(np.array([lon]), np.array([lat]))
        i = int(cells_at(grid, X, Y)[0])
        if i >= 0 and owner[i] < 0:
            owner[i], water[i] = sido_index[sido], LAND
            smp_sgg[i, :] = sgg_index[sgg]
            forced.append(i)
            print(f"  {name}: hex {i} kept as land by exception")
    print(f"  {sum(o >= 0 for o in owner)} Korean land hexes, {sum(o == FOREIGN for o in owner)} foreign; {len(slivers)} slivers fixed")

    # 시군구 per Korean hex (must lie in the owner 시도), with 7-sample mixes kept for footprints.
    sgg_to_sido = {d["sgg"]: d["sido"] for d in dongs}
    sgg_sido = [sido_index[sgg_to_sido[s]] for s in sggs]
    county = [-1] * n
    county_samples = [[] for _ in range(n)]
    for i in range(n):
        if owner[i] >= 0:
            county_samples[i] = smp_sgg[i].tolist()
    for i in range(n):
        smp = county_samples[i]
        if smp and max(smp) < 0:
            nb = [k for j in grid.neighbours(i) if owner[j] == owner[i] for k in county_samples[j] if k >= 0]
            if nb:
                smp[0] = Counter(nb).most_common(1)[0][0]
    for i, smp in enumerate(county_samples):
        valid = [k for k in smp if k >= 0]
        if not valid:
            continue
        same = [k for k in valid if sgg_sido[k] == owner[i]]
        pool = same or valid
        county[i] = smp[0] if smp[0] in pool else Counter(pool).most_common(1)[0][0]

    # Elevation, depth classes and relief.
    elev = [0] * n
    relief = [FLAT] * n
    elev_max = [0] * n
    relief_sd = [None] * n
    for i in range(n):
        if water[i] == LAND:
            m, sd = mean_std(cnt_land, sum_land, sq_land, i)
            if m is None:
                m, sd = mean_std(cnt_all, sum_all, sq_all, i)
                m = None if m is None else max(m, 0.0)
            if m is None:
                continue
            elev[i] = round(m)
            relief_sd[i] = sd
            relief[i] = MOUNTAINS if sd >= MOUNTAINS_STD else HILLS if sd >= HILLS_STD else FLAT
            if relief[i] in (HILLS, MOUNTAINS) and usw.is_valley_floor(samples_land[i]):
                relief[i] -= 1
            if samples_land[i]:
                elev_max[i] = max(0, round(max(samples_land[i])))
        else:
            ma = m_all(i)
            if ma is None:
                elev[i] = -4000
            elif water[i] != LAKE and below_n[i]:
                elev[i] = round(below_sum[i] / below_n[i])
            else:
                elev[i] = min(round(ma), 0)
            if water[i] == OCEAN:
                near = any(water[j] == LAND for j in grid.neighbours(i))
                water[i] = COAST if near or elev[i] > usw.COAST_DEPTH_M else OCEAN
    for i in forced:
        pos = [a for a in samples_land[i] if a > 0]
        elev[i] = round(sum(pos) / len(pos)) if pos else 0
        elev_max[i] = round(max(pos)) if pos else 0
        sd = (sum((v - elev[i]) ** 2 for v in pos) / len(pos)) ** 0.5 if pos else 0.0  # same thresholds, land samples only
        relief[i] = MOUNTAINS if sd >= MOUNTAINS_STD else HILLS if sd >= HILLS_STD else FLAT
        print(f"  forced hex {i}: elev {elev[i]} m (max {elev_max[i]} m, {len(pos)} samples above sea level, sd {sd:.0f} m)")
    kr_cells = [i for i in range(n) if owner[i] >= 0]
    rc = Counter(relief[i] for i in kr_cells)
    print(f"  relief (Korean land): flat {rc[FLAT]}, hills {rc[HILLS]}, mountains {rc[MOUNTAINS]}")
    names = {FLAT: "flat", HILLS: "hills", MOUNTAINS: "mountains"}
    bad = 0
    for label, lon, lat, want in RELIEF_CHECKPOINTS:
        X, Y = proj(np.array([lon]), np.array([lat]))
        i = int(cells_at(grid, X, Y)[0])
        got = names[relief[i]]
        ok = got in want
        bad += not ok
        sd = relief_sd[i]
        print(f"    {'ok ' if ok else 'BAD'} {label:14s} expect {'/'.join(want):15s} got {got:9s} (mean {elev[i]} m, sd {sd:.0f} m)" if sd is not None else f"    ?? {label} no samples")
    print(f"  relief checkpoints: {len(RELIEF_CHECKPOINTS) - bad}/{len(RELIEF_CHECKPOINTS)} as expected")

    # Land cover from ESA WorldCover (~90 m), on a ~200 m lattice inside each Korean hex.
    cover, pct = land_cover(proj, grid, owner, cxs, cys)
    for (name, *_), i in zip(FORCED_ISLANDS, forced):  # full-resolution land cover for the exception islands
        f = RAW / "worldcover_forced" / f"{name}.npz"
        if f.exists():
            counts = Counter(WC_TO_NLCD.get(int(v), 0) for v in np.load(f)["cls"].ravel())
            land = sum(v for c, v in counts.items() if c not in (0, 11))
            cover[i] = usw.dominant_cover(counts, land)
            for k, codes in usw.PCT.items():
                pct[k][i] = round(100 * sum(counts[c] for c in codes) / land) if land else 0
            print(f"  {name}: cover {cover[i]} from {land} WorldCover 10 m land pixels "
                  f"({ {k: pct[k][i] for k in usw.PCT if pct[k][i]} })")

    # Rivers: OpenStreetMap waterway=river (kr/rivers.py → data/interim/rivers.json), projected and simplified.
    W, H = grid_w, grid_h
    osm = json.load(open(ROOT / "data" / "interim" / "rivers.json", encoding="utf-8"))
    rivers = []
    for r in osm["rivers"]:
        parts = []
        for ln in r["lines"]:
            xy = np.array(ln)
            X, Y = proj(xy[:, 0], xy[:, 1])
            parts.extend(usw.clip_polyline(list(zip(X.tolist(), Y.tolist())), W, H))
        for piece in usw.join_lines(parts):
            if sum(math.dist(a, b) for a, b in zip(piece, piece[1:])) < 1.0:
                continue
            pts_ = usw.simplify(piece, 2.0)
            if len(pts_) >= 2:
                rivers.append({"name": r["name"], "rank": r["rank"], "pts": [round(v, 1) for q in pts_ for v in q]})
    print(f"  rivers: {len(rivers)} polylines from {len(osm['rivers'])} OSM rivers ≥ {osm['min_km']:g} km")

    return grid, {
        "owner": owner, "county": county, "county_samples": county_samples, "elev": elev, "elev_max": elev_max,
        "water": water, "relief": relief, "cover": cover, "pct": pct, "rivers": rivers,
    }


# WorldCover class → the NLCD code usaciv's cover rules expect.
WC_TO_NLCD = {10: 43, 20: 52, 30: 71, 40: 82, 50: 23, 60: 31, 70: 12, 80: 11, 90: 95, 95: 90, 100: 71, 0: 0}
LATTICE_REAL_KM = 0.2


def land_cover(proj, grid, owner, cxs, cys):
    tiles = []
    for f in sorted((RAW / "worldcover").glob("*.npz")):
        t = np.load(f)
        tiles.append((t["cls"], t["bounds"]))
    lattice = np.array(usw.hex_lattice(HEX_RADIUS, LATTICE_REAL_KM * UNITS_PER_KM))
    kr = np.array([i for i, o in enumerate(owner) if o >= 0])
    X = (cxs[kr][:, None] + lattice[None, :, 0]).ravel()
    Y = (cys[kr][:, None] + lattice[None, :, 1]).ravel()
    lon, lat = proj.inverse(X, Y)
    code = np.zeros(len(X), dtype=np.int64)
    for cls, (x0, y0, x1, y1) in tiles:
        m = (lon >= x0) & (lon < x1) & (lat > y0) & (lat <= y1)
        h, w = cls.shape
        c = np.clip(((lon[m] - x0) / (x1 - x0) * w).astype(np.int64), 0, w - 1)
        r = np.clip(((y1 - lat[m]) / (y1 - y0) * h).astype(np.int64), 0, h - 1)
        code[m] = cls[r, c]
    lut = np.zeros(256, dtype=np.int64)
    for k, v in WC_TO_NLCD.items():
        lut[k] = v
    # Split WorldCover tree cover by the Copernicus LC100 forest type at the same point (44 = forest, type unknown).
    ft = np.load(RAW / "forest_type.npz")
    fa, (fx0, fy0, fx1, fy1) = ft["ft"], ft["bounds"]
    fh, fw = fa.shape
    inside = (lon >= fx0) & (lon < fx1) & (lat > fy0) & (lat <= fy1)
    ftype = np.zeros(len(X), dtype=np.int64)
    c = np.clip(((lon[inside] - fx0) / (fx1 - fx0) * fw).astype(np.int64), 0, fw - 1)
    r = np.clip(((fy1 - lat[inside]) / (fy1 - fy0) * fh).astype(np.int64), 0, fh - 1)
    ftype[inside] = fa[r, c]
    ft_lut = np.full(256, 44, dtype=np.int64)
    ft_lut[[1, 2]] = 42  # evergreen (needle- or broadleaf)
    ft_lut[[3, 4]] = 41  # deciduous
    ft_lut[5] = 43  # mixed
    code_n = lut[code]
    tree = code == 10
    code_n[tree] = ft_lut[ftype[tree]]
    nlcd = code_n.reshape(len(kr), len(lattice))
    n = grid.size
    cover = [0] * n
    pct = {k: [0] * n for k in usw.PCT}
    for row, i in enumerate(kr.tolist()):
        counts = Counter(nlcd[row].tolist())
        if counts.get(44):  # forest of unknown type: give it the hex's majority known type (mixed if none)
            known = {k: counts.get(k, 0) for k in (41, 42, 43)}
            best = max(known, key=known.get) if any(known.values()) else 43
            counts[best] = counts.get(best, 0) + counts.pop(44)
        land = sum(v for c, v in counts.items() if c not in (0, 11))
        cover[i] = usw.dominant_cover(counts, land)
        if land:
            for k, codes in usw.PCT.items():
                pct[k][i] = round(100 * sum(counts[c] for c in codes) / land)
    cc = Counter(cover[i] for i in kr.tolist())
    print(f"  {len(lattice)} WorldCover points per hex; cover ids {dict(sorted(cc.items()))}")
    return cover, pct


COVER_KO = {
    1: ("활엽수림", "나무 피복(WorldCover 10)이 가장 큰 무리이고, 그중 활엽수림(Copernicus LC100 숲 유형)이 가장 많습니다."),
    2: ("침엽·상록수림", "나무 피복이 가장 큰 무리이고, 그중 상록수림(Copernicus LC100: 침엽 또는 상록 활엽)이 가장 많습니다."),
    3: ("혼효림", "나무 피복이 가장 큰 무리이고, 그중 혼효림(Copernicus LC100)이 가장 많거나 숲 유형을 알 수 없습니다."),
    4: ("관목지", "관목지(WorldCover 20)가 가장 큰 무리입니다."),
    5: ("초지", "초지(30)와 이끼·지의류(100)를 합친 것이 가장 큰 무리입니다."),
    7: ("농경지", "농경지(40: 논, 밭, 비닐하우스)가 가장 큰 무리입니다."),
    8: ("습지", "초본 습지(90)와 맹그로브(95)를 합친 것이 가장 큰 무리입니다. 갯벌과 늪지입니다."),
    9: ("시가지", f"건물·포장지(50)가 헥스 육지의 {usw.URBAN_MIN_PCT}% 이상입니다. 다른 피복과 관계없이 시가지로 봅니다."),
    10: ("나지", "맨땅·희소 식생(60)이 가장 큰 무리입니다."),
    11: ("눈·얼음", "눈과 얼음(70)이 가장 큰 무리입니다."),
}


def tables():
    cover = [{"id": 0, "key": "none", "name": "없음", "rule": "물, 외국 땅, 또는 WorldCover 육지 픽셀이 없는 헥스입니다."}]
    for cid, key, name, color, codes, rule in usw.COVER:
        if cid in COVER_KO:
            ko, rule_ko = COVER_KO[cid]
            cover.append({"id": cid, "key": key, "name": ko, "color": color, "rule": rule_ko})
    water = [
        {"id": LAND, "name": "육지", "rule": "헥스의 표본점 7개(중심 + 6개) 중 4개 이상이 SGIS 행정동 경계나 Natural Earth 국가 경계 안에 있으면 "
                                         "육지입니다. 단, 중심이 바다이고 ETOPO 2022 평균 고도가 해수면 이하이거나 표본의 절반 이상이 "
                                         "해수면 아래이면 바다로 둡니다."},
        {"id": OCEAN, "name": "대양", "color": "#1b4266", "rule": "수심 200 m보다 깊고 육지와 맞닿지 않은 바다입니다."},
        {"id": COAST, "name": "연안", "color": "#2d6d97", "rule": "육지 헥스와 맞닿았거나 수심 200 m보다 얕은 바다입니다(ETOPO 2022 평균)."},
        {"id": LAKE, "name": "호수", "color": "#3a80b0", "rule": "Natural Earth 1:10m 호수 표본점이 바다 표본점보다 많거나 해수면보다 높은 물 헥스입니다."},
    ]
    relief = [
        {"id": FLAT, "name": "평지", "rule": f"헥스 안 고도의 표준편차가 {HILLS_STD:g} m 미만입니다."},
        {"id": HILLS, "name": "언덕", "rule": f"헥스 안 고도의 표준편차가 {HILLS_STD:g} m 이상입니다."},
        {"id": MOUNTAINS, "name": "산", "rule": f"헥스 안 고도의 표준편차가 {MOUNTAINS_STD:g} m 이상입니다."},
        {"id": usw.PEAKS, "name": "고산", "rule": "한국에는 해당하는 고산이 없어 쓰지 않습니다."},
    ]
    notes = {
        "water": "SGIS 행정동 경계와 Natural Earth 1:10m 경계가 휴전선을 따라 정확히 맞지 않습니다. 평균 고도가 해수면보다 높고 "
                 "해수면 아래 표본이 절반 미만인 바다 헥스 중, 이웃 육지가 4칸 이상이거나 한국 땅과 외국 땅에 함께 닿은 헥스는 "
                 "이웃 육지에서 가장 많은 주인의 육지로 바꿉니다(usaciv의 틈새 규칙). 독도는 헥스보다 훨씬 작지만 예외로 육지 헥스로 넣었습니다.",
        "relief": f"ETOPO 2022 15초 표본(약 450 m 간격, {HEX_REAL_KM:g} km 헥스마다 약 240개) 중 -100 m 이상인 것으로 계산합니다. "
                  "헥스가 작을수록 그 안의 고도 차가 작아서 usaciv의 기준(25 km 헥스에 85/260 m)보다 낮은 기준을 씁니다. "
                  "표본의 아래쪽 60%가 평탄한 저지대인 헥스는 한 단계 낮춥니다. 평야·산 20곳으로 기준을 검증했습니다.",
        "cover": f"ESA WorldCover 2021(10 m, 약 90 m로 읽음)을 각 헥스 안 {LATTICE_REAL_KM * 1000:g} m 간격 격자로 표본 추출합니다. "
                 "영구 수면은 빼고, 비율은 나머지 육지 표본 기준입니다. 숲 유형은 Copernicus LC100 숲 유형 층으로 나눕니다.",
    }
    return {"water": water, "relief": relief, "cover": cover, "notes": notes}


def build_cities(proj, grid, wd, gn_rows, dongs, sidos, sggs, sido_names):
    owner = wd["owner"]
    sgg_name = {}
    for d in dongs:
        sgg_name[d["sgg"]] = d["sggnm"]
    sido_tree_geoms = [d["geom"] for d in dongs]
    tree = shapely.STRtree(sido_tree_geoms)

    def city_key(sido, sggnm):
        if sido in METRO_SIDO:
            return sido, SIDO_ABBR[sido], sido_names[sido]
        if sido == "12" and sggnm.endswith("구"):
            return "12-gwangju", "광주", "광주 (전남광주통합특별시)"
        k = sggnm.find("시")
        base = sggnm[:k + 1] if 0 < k < len(sggnm) - 1 else sggnm
        short = base[:-1] if base.endswith(("시", "군")) and len(base) > 2 else base
        return f"{sido}-{base}", short, f"{sido_names[sido]} {base}"

    best: dict = {}
    for r in gn_rows:
        if r[6] != "P" or int(r[14] or 0) < CITY_MIN_POP or r[7] == "PPLX":
            continue
        lat, lon, pop = float(r[4]), float(r[5]), int(r[14])
        hits = tree.query(shapely.points(lon, lat), predicate="within")
        if not len(hits):
            continue
        d = dongs[int(hits[0])]
        key, short, full = city_key(d["sido"], d["sggnm"])
        if key not in best or pop > best[key]["population"]:
            best[key] = {"key": key, "name": short, "full": full, "sido": d["sido"], "lon": lon, "lat": lat,
                         "population": pop, "geonames": r[1]}
    cities = sorted(best.values(), key=lambda c: -c["population"])

    # Members (시군구 codes) per city, for footprints.
    sgg_list = list(sggs)
    sgg_to_sido = {d["sgg"]: d["sido"] for d in dongs}
    sgg_city = [city_key(sgg_to_sido[s], sgg_name[s])[0] for s in sgg_list]
    members = {c["key"]: {k for k, ck in enumerate(sgg_city) if ck == c["key"]} for c in cities}

    sido_index = {s: k for k, s in enumerate(sidos)}
    taken: set = set()
    out = []
    for c in cities:
        X, Y = proj(np.array([c["lon"]]), np.array([c["lat"]]))
        x, y = float(X[0]), float(Y[0])
        st = sido_index[c["sido"]]
        cell = grid.cell_at(x, y)
        if cell < 0 or owner[cell] < 0:
            cell = nearest_land(grid, owner, max(cell, 0), x, y, st)
        if cell in taken:
            alt = free_cell(grid, owner, taken, cell, x, y, st)
            cell = alt if alt is not None else cell
        taken.add(cell)
        fp = {i for i, smp in enumerate(wd["county_samples"])
              if owner[i] >= 0 and sum(1 for k in smp if k in members[c["key"]]) >= 4}
        fp.add(cell)
        out.append({
            "id": c["key"], "name": c["name"], "full": c["full"], "states": [SIDO_ABBR[c["sido"]]],
            "metro": c["population"] >= 200_000, "capital": c["key"] == "11",
            "x": round(x, 1), "y": round(y, 1), "cell": cell,
            "population": c["population"], "employed": None,
            "yields": {"food": None, "production": None, "gold": None, "science": None, "culture": None},
            "jobs": {}, "median_income": None, "median_rent": None, "home_value": None, "unemployment": None,
            "rent_burden": None, "gdp": None, "gdp_year": None, "growth": None, "growth_years": None,
            "counties": sorted(sgg_list[k] for k in members[c["key"]]), "footprint": sorted(fp), "pop_series": None,
        })
    for rank, c in enumerate(out, 1):
        c["ranks"] = {"population": rank, "gdp": None, "gdp_per_capita": None, "growth": None,
                      "food": None, "production": None, "gold": None, "science": None, "culture": None}
    for c in out:
        others = sorted((o for o in out if o is not c), key=lambda o: abs(math.log(o["population"] / c["population"])))
        c["peers"] = [o["id"] for o in others[:5]]
    print(f"  {len(out)} cities (GeoNames ≥ {CITY_MIN_POP:,}): " + ", ".join(f"{c['name']} {c['population']:,}" for c in out[:12]) + " …")
    return out


SOURCES = [
    ("sgis_admdong", "행정동 경계 (SGIS, admdongkor ver20261001)", "통계청 SGIS; 가공 vuski/admdongkor",
     "https://github.com/vuski/admdongkor", "공공누리 제1유형 / CC BY 4.0",
     "행정동 경계입니다. 여기서 시도와 시군구로 합쳤습니다. 2026년 광주광역시·전라남도 통합(전남광주통합특별시)이 반영돼 있습니다.",
     ["육지와 바다", "시도·시군구 경계", "인구 밀도 면적"], ["admdong.geojson"]),
    ("etopo2022", "ETOPO 2022 15초 지형 고도", "NOAA NCEI", "https://www.ncei.noaa.gov/products/etopo-global-relief-model",
     "퍼블릭 도메인", "육지 고도(Copernicus GLO-30 기반)와 바다 수심, 약 450 m 간격 표본을 OPeNDAP으로 한국 범위만 읽었습니다.",
     ["기복", "음영", "수심", "고도 렌즈"], ["etopo15s.npz"]),
    ("worldcover", "ESA WorldCover 2021 v200 (10 m)", "European Space Agency", "https://esa-worldcover.org/",
     "CC BY 4.0", "전 세계 토지 피복 지도입니다. 클라우드 최적화 GeoTIFF에서 약 90 m 해상도로 읽었고, 독도는 10 m 원본으로 읽었습니다.",
     ["토지 피복", "숲·농경지·시가지 렌즈"],
     ["worldcover/N33E123.npz", "worldcover/N33E126.npz", "worldcover/N33E129.npz", "worldcover/N36E123.npz",
      "worldcover/N36E126.npz", "worldcover/N36E129.npz", "worldcover_forced/독도.npz"]),
    ("copernicus_lc100", "Copernicus 전 지구 토지 피복 100 m (2019), 숲 유형 층", "Copernicus Global Land Service",
     "https://zenodo.org/records/3939050", "CC BY 4.0",
     "숲 유형(상록/낙엽/혼효)으로 WorldCover의 나무 피복을 나눴습니다.", ["숲 유형"], ["forest_type.npz"]),
    ("osm", "OpenStreetMap (Geofabrik 대한민국 추출본)", "OpenStreetMap 기여자", "https://download.geofabrik.de/asia/south-korea.html",
     "ODbL 1.0", "이름 있는 waterway=river 관계와 길 중 30 km 이상인 것입니다.", ["강"], ["south-korea-latest.osm.pbf"]),
    ("natural_earth", "Natural Earth 1:10m (v5.1.2)", "Natural Earth", "https://www.naturalearthdata.com/",
     "퍼블릭 도메인", "북한·중국·일본의 국경선과 호수입니다.", ["이웃 나라", "호수"],
     ["ne_10m_admin_0_countries.geojson", "ne_10m_lakes.geojson"]),
    ("geonames", "GeoNames 대한민국 덤프", "GeoNames", "https://www.geonames.org/", "CC BY 4.0",
     "인구 5만 명 이상인 장소의 위치입니다. 도시 표시 위치와 도시 목록을 정하는 데 썼습니다.", ["도시 위치"], ["KR.zip"]),
    ("kosis", "KOSIS 국가통계포털 통계표", "통계청 외 (KOSIS)", "https://kosis.kr/", "출처 표시 후 이용 (KOSIS 이용약관)",
     "API 키 없이 KOSIS 통계표 화면에서 받은 표입니다: 주민등록인구·5세별 인구(행정안전부, 2025.11·2026.11), "
     "시도 GRDP 2024p와 시도별 시군구 GRDP 2023, 사업체노동실태현황 2024(고용노동부, 산업 대분류별 종사자), "
     "지역별고용조사 2026 상반기(취업자·고용률·실업률·산업별 취업자), 근로소득 연말정산 2024(국세청).",
     ["인구와 인구 증감", "산출: 식량·생산·금·과학·문화", "일자리", "실업률", "사람·번영 렌즈"],
     ["econ/*.csv"]),
]


def build_sources() -> list:
    import datetime
    import hashlib

    from fetch import FILES, ETOPO_URL, WC_URL, FOREST_URL  # noqa: E402

    def url_for(f):
        if f in FILES:
            return FILES[f]
        if f.startswith("econ/"):
            urls = RAW / "econ" / "_urls.json"
            return json.loads(urls.read_text(encoding="utf-8")).get(f[5:], "") if urls.exists() else ""
        if f.startswith("worldcover/"):
            return WC_URL.format(f.split("/")[1][:-4])
        return {"etopo15s.npz": ETOPO_URL, "forest_type.npz": FOREST_URL}.get(f, "")

    out = []
    for sid, title, pub, home, lic, desc, used, patterns in SOURCES:
        fl = []
        files = [g for f in patterns for g in (sorted(x.relative_to(RAW).as_posix() for x in RAW.glob(f)) if "*" in f else [f])]
        for f in files:
            path = RAW / f
            if not path.exists():
                continue
            h = hashlib.sha256()
            with open(path, "rb") as fh:
                for chunk in iter(lambda: fh.read(1 << 20), b""):
                    h.update(chunk)
            t = datetime.datetime.fromtimestamp(path.stat().st_mtime, datetime.timezone.utc).isoformat(timespec="seconds")
            fl.append({"file": f, "url": url_for(f), "retrieved": t, "sha256": h.hexdigest(), "bytes": path.stat().st_size})
        out.append({"id": sid, "title": title, "publisher": pub, "homepage": home, "license": lic, "description": desc,
                    "used_for": used, "vintage": None, "files": fl})
    return out


SEARCH_NORM_OLD = 'const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();'
SEARCH_NORM_NEW = 'const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").normalize("NFC").toLowerCase().replace(/[^a-z0-9가-힣ㄱ-ㆎ]+/g, " ").trim();'

# Text in usaciv's page that names the United States or its data sources (everything else is data-driven).
TEXT_PATCHES = [
    ("index.html", "<title>usaciv — the United States as a strategy game</title>", "<title>대한민국 · usaciv 한국판</title>"),
    ("index.html", 'title="United States"', 'title="대한민국"'),
    ("index.html", '<span class="brand-text">United States</span>', '<span class="brand-text">대한민국</span>'),
    ("js/app/share.js", 'ctx.fillText("UNITED STATES"', 'ctx.fillText("대한민국"'),
    ("js/main.js", '"Hex map of the contiguous United States"', '"대한민국 헥스 지도"'),
    # search: keep Hangul (usaciv's normaliser drops everything but a-z0-9, and NFD splits Hangul into jamo)
    ("js/app/search.js", SEARCH_NORM_OLD, SEARCH_NORM_NEW),
    ("js/app/help.js", '<a href="usaciv-source.zip" download>usaciv-source.zip</a> (MIT; run it with uv, see its README).',
     '<a href="https://karpathy.ai/usaciv/usaciv-source.zip">usaciv-source.zip</a> (Andrej Karpathy, MIT). 이 한국판은 '
     '그 코드에 한국 데이터를 넣어 만들었습니다.'),
    ("js/ui/statePanel.js", "` · FIPS ${esc(geo.fips)}`", "` · 코드 ${esc(geo.fips)}`"),
    ("js/ui/statePanel.js", "Ranks are among the ${count} mapped states + DC (1 = largest).",
     "순위는 ${count}개 시도 중 순위입니다 (1 = 가장 큼)."),
    ("js/ui/cityPanel.js", "(tables C24030, B19025, B19013, B25064, B25077, B23025)", ""),
    ("js/ui/cityPanel.js", "Green ×N = this industry's share of jobs is N× the U.S. share.",
     "초록색 ×N = 이 산업의 종사자 비중이 전국 비중의 N배라는 뜻입니다."),
    ("js/ui/infoPanel.js", "` (U.S. ${p(n.growth)})`", "` (전국 ${p(n.growth)})`"),
    ("js/ui/infoPanel.js", "Census population estimates: ", ""),
    ("js/ui/yieldReport.js", 'label: "United States", value: n.growth', 'label: "대한민국", value: n.growth'),
    ("js/ui/yieldReport.js", 'label: "United States", value: n.unemployment', 'label: "대한민국", value: n.unemployment'),
    ("js/ext/cityView/index.js",
     "These are residents' industries (ACS). The metro's specialised districts, from jobs counted at employers (BLS QCEW), are in the City View.",
     "도시의 특화 지구는 도시 보기에서 볼 수 있습니다."),
    ("js/ui/pedia.js", "This is the real United States, drawn like a strategy game.",
     "실제 대한민국을 전략 게임처럼 그린 지도입니다. Andrej Karpathy의 usaciv(MIT)를 바탕으로 한국 공공 데이터를 넣었습니다."),
    ("js/ui/pedia.js", "The lower 48 states are projected (Albers equal-area)",
     "대한민국을 알베르스 정적 투영으로 펼친 뒤(헥스 하나가 약 8 km가 되도록 축척 조정)"),
    ("js/ui/pedia.js", "hexes, each ${data.world.grid.radius * 2} km corner to corner. Each hex belongs to the state and county under its centre.",
     "개의 헥스로 나눴습니다. 각 헥스는 7곳 표본(가운데와 꼭짓점 쪽 6곳)의 다수결로 시도를 정하고, 시군구는 가운데 표본이 같은 시도면 그 시군구, 아니면 그 시도 표본 중 가장 많은 시군구로 정합니다. 독도는 헥스보다 훨씬 작지만 예외로 "
     "육지 헥스로 넣었습니다."),
    ("js/ui/pedia.js", "Each hex averages the ETOPO1 elevation samples inside it.",
     "각 헥스의 고도는 그 안에 있는 ETOPO 2022(15″) 고도 표본의 평균입니다."),
    ("js/ui/pedia.js", "<p><b>Ranks</b> (\"#3 of 49\") compare the 48 contiguous states and the District of Columbia; 1 is the largest. Alaska,\n      Hawaii and the territories are not mapped yet, so they are not ranked.</p>",
     "<p><b>순위</b>는 16개 시도를 비교합니다. 1이 가장 큽니다.</p>"),
    ("js/render/art/city.js", "  if (C) paintCapitolGround(p, C);", "  if (C) paintPalaceGround(p, C);"),
    ("js/render/art/city.js", "  if (C) items.push(...capitolItems(p, C));", "  if (C) items.push(...palaceItems(p, C));"),
]


def apply_site_patches(site: Path) -> None:
    by_file: dict = {}
    for f, a, b in TEXT_PATCHES:
        by_file.setdefault(f, []).append((a, b))
    for f, pairs in by_file.items():
        patch_text(site / f, pairs)
    # the palace art goes in front of the capitol section of city.js
    city = site / "js" / "render" / "art" / "city.js"
    t = city.read_text(encoding="utf-8")
    marker = "// --- the capitol complex"
    assert t.count(marker) == 1
    palace = (ROOT / "kr" / "patches" / "palace.js").read_text(encoding="utf-8")
    city.write_text(t.replace(marker, palace + marker), encoding="utf-8")


LENS_GROUPS = [{"id": "people", "name": "사람"}, {"id": "prosperity", "name": "번영"},
               {"id": "land", "name": "국토"}]
DOMAIN_NOTE_KO = " 색은 헥스 값의 2~98 백분위 범위에 걸쳐 칠하고, 범위 밖 값은 양 끝 색으로 그립니다."
LAND_LENS_KO = {
    "forest": ("숲", "헥스 육지 중 나무로 덮인 비율입니다(ESA WorldCover 10)."),
    "farmland": ("농경지", "헥스 육지 중 논, 밭, 비닐하우스 같은 농경지 비율입니다(ESA WorldCover 40)."),
    "developed": ("시가지", "헥스 육지 중 건물과 포장지 비율입니다(ESA WorldCover 50)."),
}


def spread(county_vals: list, wd: dict, digits: int = 4) -> list:
    """Per-hex value: mean over the hex's 7 시군구 samples that have a value (area-weighted), None off Korea."""
    out = []
    for i, smp in enumerate(wd["county_samples"]):
        if wd["owner"][i] < 0:
            out.append(None)
            continue
        vals = [county_vals[k] for k in smp if k >= 0 and county_vals[k] is not None]
        out.append(round(sum(vals) / len(vals), digits) if vals else None)
    return out


def build_lenses(wd: dict, county_lenses: list) -> dict:
    """Land lenses from the per-hex WorldCover shares, elevation, plus 시군구 lenses (values already per hex)."""
    lenses = []
    korea = [o >= 0 for o in wd["owner"]]
    for lid, (keys, meta) in LAND_LENSES.items():
        vals = [round(sum(wd["pct"][k][i] for k in keys) / 100, 3) if korea[i] and wd["cover"][i] > 0 else None
                for i in range(len(korea))]
        name, desc = LAND_LENS_KO[lid]
        lenses.append({"id": lid, "group": "land", **meta, "name": name, "description": desc + DOMAIN_NOTE_KO, "unit": "육지 비율",
                       "format": "pct", "scale": "linear", "higher_is": "neutral", "source": "worldcover",
                       "domain": percentile_domain(vals, False), "values": vals})
    elev = [wd["elev"][i] if korea[i] else None for i in range(len(korea))]
    lenses.append({"id": "elevation", "group": "land", "name": "고도", "icon": "terrain", "emoji": "⛰️",
                   "unit": "평균 고도, m", "format": "int", "scale": "linear", "higher_is": "neutral",
                   "ramp": ["#0d2b1d", "#2f5e2e", "#7f8f3c", "#c2a04f", "#e0c9a0", "#ffffff"], "source": "etopo2022",
                   "description": "헥스 안 육지 표본의 ETOPO 2022 평균 고도입니다." + DOMAIN_NOTE_KO,
                   "domain": percentile_domain(elev, False), "values": elev})
    lenses = county_lenses + lenses
    groups = [g for g in LENS_GROUPS if any(l["group"] == g["id"] for l in lenses)]
    return {"vintage": "주민등록인구 2026.11 · 지역별고용조사 2026 상반기 · GRDP 2023 · 근로소득 2024", "groups": groups,
            "lenses": lenses}


# --- economy (kr/econ.py: keyless KOSIS tables) ----------------------------------------------------------------------
YIELD_DEFS = [
    {"key": "food", "icon": "y-food", "emoji": "🌾", "label": "식량", "color": "#7fbf3f", "unit": "workers",
     "industries": ["agriculture"],
     "description": "농림어업 취업자 수(사는 곳 기준, 통계청 지역별고용조사 2026년 상반기, 천 명 단위). 개인 농가도 포함합니다."},
    {"key": "production", "icon": "y-production", "emoji": "⚙️", "label": "생산", "color": "#d9823b", "unit": "workers",
     "industries": ["manufacturing", "construction", "mining"],
     "description": "제조업·건설업·광업 종사자 수(일터 기준, 고용노동부 사업체노동실태현황 2024)."},
    {"key": "gold", "icon": "y-gold", "emoji": "💰", "label": "금", "color": "#f2c94c", "unit": "usd", "industries": [],
     "description": "지역내총생산(GRDP, 명목, 원). 시도는 2024년 잠정치, 시·군은 시도가 발표한 2023년 시군구 GRDP입니다. "
                    "일반구가 있는 시는 시 단위로만 발표됩니다."},
    {"key": "science", "icon": "y-science", "emoji": "🔬", "label": "과학", "color": "#4fa3e0", "unit": "workers",
     "industries": ["professional", "information"],
     "description": "전문·과학·기술 서비스업과 정보통신업 종사자 수(일터 기준, 사업체노동실태현황 2024)."},
    {"key": "culture", "icon": "y-culture", "emoji": "🎭", "label": "문화", "color": "#b07ce0", "unit": "workers",
     "industries": ["arts"],
     "description": "예술·스포츠·여가 서비스업 종사자 수(일터 기준, 사업체노동실태현황 2024)."},
]
NATION_VINTAGE = "주민등록인구 2026.11, 사업체노동실태현황 2024, 지역별고용조사 2026 상반기"
GDP_VINTAGE = "GRDP 2024p(시도)·2023(시군구)"


def econ_record(ec, members: set, gdp, gdp_year, jobs=None) -> dict:
    """Economic fields of an area made of the 시군구 indices `members`."""
    pop = sum(ec["sgg_pop"][k] or 0 for k in members) or None
    prev = sum(ec["sgg_pop_prev"][k] or 0 for k in members) or None
    growth = round(pop / prev - 1, 4) if pop and prev and abs(pop / prev - 1) < 0.25 else None
    jobs = dict(jobs) if jobs is not None else econ.area_jobs(ec, members)
    farm = econ.area_sum(ec, members, "farm_workers")
    if farm is not None:    # the workplace survey leaves out farm households: 농림어업 from the residence survey
        jobs["agriculture"] = farm
    active, unemployed = econ.area_sum(ec, members, "active"), econ.area_sum(ec, members, "unemployed")
    j = lambda *ks: sum(jobs.get(k, 0) for k in ks) if jobs else None
    i = lambda v: int(round(v)) if v is not None else None
    return {
        "population": i(pop), "employed": i(econ.area_sum(ec, members, "employed")),
        "yields": {"food": i(econ.area_sum(ec, members, "farm_workers")), "production": i(j("manufacturing", "construction", "mining")),
                   "gold": i(gdp), "science": i(j("professional", "information")), "culture": i(j("arts"))},
        "jobs": {k: i(v) for k, v in (jobs or {}).items()},
        "wage": i(wa / wp) if (wa := econ.area_sum(ec, members, "wage_amount")) and (wp := econ.area_sum(ec, members, "wage_people")) else None, "unemployment": round(unemployed / active, 4) if active and unemployed is not None else None,
        "gdp": gdp, "gdp_year": gdp_year if gdp else None, "growth": growth, "growth_years": econ.POP_YEARS if growth is not None else None,
    }


def rank(items, key, reverse=True):
    """1..N rank by key (None → None), ties by population."""
    have = [it for it in items if key(it) is not None]
    have.sort(key=lambda it: (-(key(it)) if reverse else key(it), -(it["population"] or 0)))
    return {id(it): r for r, it in enumerate(have, 1)}


def apply_econ(ec, cities, states, nation, sggs, sidos):
    sgg_index = {s: k for k, s in enumerate(sggs)}
    sido_members = {sd: {k for k, s in enumerate(sggs) if s[:2] == sd} for sd in sidos}
    for c in cities:
        members = {sgg_index[s] for s in c["counties"]}
        sd = c["id"] if c["id"] in sido_members else None
        if sd:     # a 특별·광역시 (or 세종) city is its whole 시도
            c.update(econ_record(ec, members, ec["sido"][sd].get("gdp"), 2024, ec["sido"][sd].get("jobs")))
        else:
            c.update(econ_record(ec, members, econ.area_sum(ec, members, "gdp"), 2023))
        c["metro"] = (c["population"] or 0) >= 200_000
    for st in states:
        sv = ec["sido"][st["fips"]]
        rec = econ_record(ec, sido_members[st["fips"]], sv.get("gdp"), 2024, sv.get("jobs"))
        rec["population"] = int(sv["pop"]) if sv.get("pop") else rec["population"]
        if sv.get("pop") and sv.get("pop_prev"):
            rec["growth"] = round(sv["pop"] / sv["pop_prev"] - 1, 4)
            rec["growth_years"] = econ.POP_YEARS
        st.update(rec)
    # ranks
    cities.sort(key=lambda c: -(c["population"] or 0))
    keys = {"population": lambda c: c["population"], "gdp": lambda c: c["gdp"],
            "gdp_per_capita": lambda c: c["gdp"] / c["population"] if c["gdp"] and c["population"] else None,
            "growth": lambda c: c["growth"]}
    keys.update({y["key"]: (lambda c, k=y["key"]: c["yields"][k]) for y in YIELD_DEFS})
    for name, f in keys.items():
        r = rank(cities, f)
        for c in cities:
            c["ranks"][name] = r.get(id(c))
    for c in cities:
        others = sorted((o for o in cities if o is not c), key=lambda o: abs(math.log(o["population"] / c["population"])))
        c["peers"] = [o["id"] for o in others[:5]]
    for name in [y["key"] for y in YIELD_DEFS]:
        r = rank(states, lambda st, k=name: st["yields"][k])
        for st in states:
            st["ranks"][name] = r.get(id(st))
    # nation
    nat_jobs: dict = {}
    for st in states:
        for k, v in (st["jobs"] or {}).items():
            nat_jobs[k] = nat_jobs.get(k, 0) + v
    nv = ec["nation"]
    tot = lambda f: sum(st[f] or 0 for st in states) or None
    act = econ.area_sum(ec, set(range(len(sggs))), "active")
    unemp = econ.area_sum(ec, set(range(len(sggs))), "unemployed")
    nation["nation"].update({
        "population": int(nv["pop"]), "employed": tot("employed"), "jobs": nat_jobs, "gdp": int(nv["gdp"]), "gdp_year": 2024,
        "yields": {y["key"]: (int(nv["gdp"]) if y["key"] == "gold" else sum(st["yields"][y["key"]] or 0 for st in states))
                   for y in YIELD_DEFS},
        "unemployment": round(unemp / act, 4) if act and unemp else None,
        "growth": round(nv["pop"] / nv["pop_prev"] - 1, 4) if nv.get("pop") and nv.get("pop_prev") else None,
        "growth_years": econ.POP_YEARS, "wage": round(nv["wage_pp"]) if nv.get("wage_pp") else None,
    })
    nation.update({"vintage": NATION_VINTAGE, "year": 2026, "gdp_vintage": GDP_VINTAGE, "yields": YIELD_DEFS,
                   "industries": econ.INDUSTRY_LABELS})
    print(f"  economy: 인구 {nv.get('pop'):,.0f}, GDP {nv.get('gdp') / 1e12:,.0f}조 원, "
          f"취업자 {nation['nation']['employed']:,.0f}, 실업률 {nation['nation']['unemployment']}")
    for c in cities[:6]:
        print(f"    {c['name']}: 인구 {c['population']:,} GRDP {c['gdp'] and c['gdp'] / 1e12:.1f}조 "
              f"식량 {c['yields']['food']} 생산 {c['yields']['production']} 과학 {c['yields']['science']} 문화 {c['yields']['culture']}")


def econ_lenses(ec, wd, sgg_area) -> list:
    n = len(ec["sgg_pop"])
    pop, prev = ec["sgg_pop"], ec["sgg_pop_prev"]

    def per_unit(num_field, den):
        out = [None] * n
        for k in range(n):
            u, v = econ.unit_of(ec, k, num_field)
            if u is None:
                continue
            d = den(u)
            out[k] = v / d if d else None
        return out
    unit_pop = lambda u: sum(pop[k] or 0 for k in u)
    unit_wage_people = lambda u: next((v.get("wage_people") for uu, v in ec["units"].items() if uu == u), None)
    density = [pop[k] / sgg_area[k] if pop[k] and sgg_area[k] else None for k in range(n)]
    growth = [pop[k] / prev[k] - 1 if pop[k] and prev[k] else None for k in range(n)]
    gdp_pc = per_unit("gdp", unit_pop)
    wage = per_unit("wage_amount", unit_wage_people)
    emp_rate = [None] * n
    unemp = [None] * n
    for k in range(n):
        u, v = econ.unit_of(ec, k, "emp_rate")
        if u is not None:
            emp_rate[k] = v / 100
            unemp[k] = (ec["units"][u].get("unemp_rate") or 0) / 100
    defs = [
        ("density", "people", "인구 밀도", "l-people", "👥", "명/km²", "int", "log", "neutral",
         ["#1b1035", "#4b2377", "#9a3b8a", "#e0645e", "#f9b24a", "#fff3a8"], density, 1,
         "시군구 주민등록인구(2026.11)를 행정구역 면적(SGIS 행정동 경계)으로 나눈 값입니다."),
        ("aging", "people", "고령 인구", "l-age", "🧓", "65세 이상 인구 비율", "pct", "linear", "neutral",
         ["#00224e", "#35456c", "#666970", "#948e77", "#c8b866", "#fee838"], ec["sgg_age65"], 4,
         "주민등록인구 중 65세 이상 비율입니다(2026.11)."),
        ("growth", "people", "인구 증감", "l-people", "📈", "1년 인구 변화율", "pct", "linear", "good",
         ["#67001f", "#d6604d", "#f7f7f7", "#92c5de", "#2166ac", "#053061"], growth, 4,
         "2025년 11월에서 2026년 11월까지 주민등록인구 변화율입니다."),
        ("income", "prosperity", "근로소득", "l-income", "💵", "근로자 1인당 연간 급여, 원", "usd", "linear", "good",
         ["#3a1c0b", "#7a4413", "#b8781f", "#e3b23c", "#f6e27f", "#fffbe0"], wage, 0,
         "근로소득 연말정산 급여총계를 인원으로 나눈 값입니다(국세청 2024, 주소지 기준). 일반구가 있는 시는 시 전체 값입니다."),
        ("grdp", "prosperity", "1인당 GRDP", "l-income", "🏭", "주민 1인당 지역내총생산, 원", "usd", "log", "good",
         ["#0b2a2e", "#165a5c", "#2f8f83", "#7cc29a", "#d4ecb0", "#ffffe0"], gdp_pc, 0,
         "시군구 GRDP(2023, 명목)를 주민등록인구로 나눈 값입니다. 공장·사무실이 많은 곳은 일하러 오는 사람 몫까지 잡혀 높게 나옵니다."),
        ("employment", "prosperity", "고용률", "l-income", "💼", "15세 이상 인구 중 취업자 비율", "pct", "linear", "good",
         ["#08203e", "#0f4c81", "#2a7fc1", "#5fa8e0", "#a6d1f2", "#eaf5ff"], emp_rate, 4,
         "통계청 지역별고용조사 2026년 상반기 고용률입니다(사는 곳 기준)."),
        ("unemployment", "prosperity", "실업률", "l-poverty", "📉", "경제활동인구 중 실업자 비율", "pct", "linear", "bad",
         ["#03051a", "#4c1d4b", "#a11a5b", "#e83f3f", "#f69c73", "#faebdd"], unemp, 4,
         "통계청 지역별고용조사 2026년 상반기 실업률입니다(사는 곳 기준)."),
    ]
    out = []
    for lid, group, name, icon, emoji, unit, fmt, scale, hi, ramp, vals, digits, desc in defs:
        hexvals = spread([round(v, 6) if v is not None else None for v in vals], wd, digits if digits else 0)
        if not digits:
            hexvals = [round(v) if v is not None else None for v in hexvals]
        out.append({"id": lid, "group": group, "name": name, "icon": icon, "emoji": emoji, "unit": unit, "format": fmt,
                    "scale": scale, "higher_is": hi, "ramp": ramp, "source": "kosis",
                    "description": desc + DOMAIN_NOTE_KO, "domain": percentile_domain(hexvals, scale == "log"),
                    "values": hexvals})
    return out


def patch_text(path: Path, pairs) -> None:
    t = path.read_text(encoding="utf-8")
    for a, b in pairs:
        if a not in t:
            raise SystemExit(f"patch target not found in {path.name}: {a!r}")
        t = t.replace(a, b)
    path.write_text(t, encoding="utf-8")


def main():
    print("Korea map build")
    dongs = load_dongs()
    sidos = sorted({d["sido"] for d in dongs})
    sggs = sorted({d["sgg"] for d in dongs})
    sido_names = {d["sido"]: d["sidonm"] for d in dongs}

    proj = KoreaAlbers()
    allpts = np.vstack([np.array(g.exterior.coords)[:, :2] for d in dongs
                        for g in (d["geom"].geoms if d["geom"].geom_type == "MultiPolygon" else [d["geom"]])])
    proj.width, proj.height = proj.fit(allpts[:, 0], allpts[:, 1])
    grid, wd = build_world(proj, dongs, sidos, sggs)

    sgg_names = {}
    for d in dongs:
        sgg_names[d["sgg"]] = d["sggnm"]
    states_out = [{"fips": s, "abbr": SIDO_ABBR[s], "name": sido_names[s]} for s in sidos]
    world = {
        "version": 2, "grid": grid.to_dict(), "width": round(proj.width, 1), "height": round(proj.height, 1),
        "margin": MARGIN, "owner": wd["owner"], "county": wd["county"], "elev": wd["elev"], "elev_max": wd["elev_max"],
        "water": wd["water"], "relief": wd["relief"], "cover": wd["cover"], "pct": wd["pct"], "tables": tables(),
        "states": states_out, "counties": [{"geoid": s, "name": sgg_names[s]} for s in sggs], "rivers": wd["rivers"],
    }

    gn = load_geonames()
    cities = build_cities(proj, grid, wd, gn, dongs, sidos, sggs, sido_names)

    # 시도 (states.json): population from GeoNames ADM1 (광주 + 전남 summed for the merged 시도).
    pop = Counter()
    for r in gn:
        if r[7] == "ADM1" and r[10] in GN_ADMIN1:
            pop[GN_ADMIN1[r[10]]] += int(r[14] or 0)
    hex_km2 = 1.5 * SQRT3 * HEX_REAL_KM ** 2
    states = []
    for k, s in enumerate(sidos):
        cells = [i for i, o in enumerate(wd["owner"]) if o == k]
        land = None
        with_cover = [i for i in cells if wd["cover"][i] > 0]
        if with_cover:
            land = {key: round(sum(wd["pct"][key][i] for i in with_cover) / len(with_cover) / 100, 3) for key in usw.PCT}
        states.append({
            "fips": s, "abbr": SIDO_ABBR[s], "name": sido_names[s], "population": pop[s] or None, "employed": None,
            "yields": {"food": None, "production": None, "gold": None, "science": None, "culture": None}, "jobs": {},
            "median_income": None, "median_rent": None, "home_value": None, "unemployment": None, "rent_burden": None,
            "gdp": None, "gdp_year": None, "growth": None, "growth_years": None,
            "ranks": {"food": None, "production": None, "gold": None, "science": None, "culture": None},
            "label": label_anchor(grid, wd["owner"], k, sido_names[s]), "land": land, "energy": None,
            "hexes": len(cells), "hex_area_km2": round(len(cells) * hex_km2),
        })

    us_nation = json.load(open(VENDOR / "web" / "data" / "nation.json", encoding="utf-8"))
    nation = {
        "vintage": "GeoNames (population)", "year": 2026, "gdp_vintage": None,
        "nation": {"name": "대한민국", "population": sum(pop.values()), "employed": None,
                   "yields": {"food": None, "production": None, "gold": None, "science": None, "culture": None},
                   "jobs": {}, "gdp": None, "growth": None, "growth_years": None},
        "yields": us_nation["yields"], "industries": us_nation["industries"],
    }

    sgg_sido = {d["sgg"]: d["sido"] for d in dongs}
    ec = econ.load(sggs, sgg_names, sgg_sido, sidos)
    apply_econ(ec, cities, states, nation, sggs, sidos)
    sgg_area = [0.0] * len(sggs)
    sgg_index = {s: k for k, s in enumerate(sggs)}
    for d in dongs:
        sgg_area[sgg_index[d["sgg"]]] += proj.geom(d["geom"]).area / UNITS_PER_KM ** 2
    county_lenses = econ_lenses(ec, wd, sgg_area)

    sources = build_sources()

    # Site = usaciv's web/ (code) + Korea patches (→ data/build/site_base, what the translation patches are written
    # against) + Korean UI translation (kr/patches/ko) + our data.
    import apply_ko

    base = apply_ko.BASE
    if base.exists():
        shutil.rmtree(base)
    shutil.copytree(VENDOR / "web", base, ignore=shutil.ignore_patterns("data", "dev"))
    apply_site_patches(base)
    if SITE.exists():
        shutil.rmtree(SITE)
    shutil.copytree(base, SITE)
    n_ko = len(apply_ko.load())
    apply_ko.apply(SITE)
    print(f"  {n_ko} Korean UI patches applied")
    (SITE / "data").mkdir()
    lenses = build_lenses(wd, county_lenses)
    print(f"  lenses: {[l['id'] for l in lenses['lenses']]}")
    for name, obj in [("world", world), ("cities", cities), ("states", states), ("nation", nation), ("lenses", lenses)]:
        with open(SITE / "data" / f"{name}.json", "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    with open(SITE / "data" / "sources.json", "w", encoding="utf-8") as f:
        json.dump(sources, f, ensure_ascii=False, separators=(",", ":"))
    print(f"  wrote {SITE / 'data'}")


if __name__ == "__main__":
    main()
