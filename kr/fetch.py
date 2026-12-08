"""Download the raw inputs for the Korea map into data/raw/ (cached: existing files are kept).

All sources are public and need no API key:
  admdong.geojson   vuski/admdongkor 행정동 경계 (SGIS 원자료, KOGL Type 1 / CC BY 4.0)
  KR.zip            GeoNames South Korea dump (CC BY 4.0): cities, populations
  ne_10m_*.geojson  Natural Earth 10m (public domain): neighbouring countries, lakes, rivers
  etopo15s.npz      NOAA ETOPO 2022 15 arc-second surface elevation (public domain), Korea window, via OPeNDAP
  worldcover/*.npz  ESA WorldCover 2021 v200 10 m land cover (CC BY 4.0), read at ~100 m from the AWS COGs
  forest_type.npz   Copernicus LC100 2019 forest-type layer (CC BY 4.0), Korea window, from Zenodo
  south-korea-latest.osm.pbf  OpenStreetMap extract from Geofabrik (ODbL): rivers
"""
from __future__ import annotations

import struct
import sys
import urllib.request
from pathlib import Path

import numpy as np

RAW = Path(__file__).resolve().parent.parent / "data" / "raw"
UA = {"User-Agent": "korea-civ-pipeline/0.1"}

ADM_VER = "ver20261001"
FILES = {
    "admdong.geojson": f"https://raw.githubusercontent.com/vuski/admdongkor/master/{ADM_VER}/HangJeongDong_{ADM_VER}.geojson",
    "KR.zip": "https://download.geonames.org/export/dump/KR.zip",
    **{f"{n}.geojson": f"https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/{n}.geojson"
       for n in ("ne_10m_admin_0_countries", "ne_10m_lakes", "ne_10m_rivers_lake_centerlines")},
    "south-korea-latest.osm.pbf": "https://download.geofabrik.de/asia/south-korea-latest.osm.pbf",
}

# ETOPO 2022 15" tile N45E120 covers lat 30..45, lon 120..135 (3600 x 3600, cell centres at k/240 + 1/480).
ETOPO_URL = ("https://www.ngdc.noaa.gov/thredds/dodsC/global/ETOPO2022/15s/15s_surface_elev_netcdf/"
             "ETOPO_2022_v1_15s_N45E120_surface.nc.dods")
ETOPO_WINDOW = (32.5, 39.5, 123.5, 132.5)  # lat0, lat1, lon0, lon1

WC_TILES = ["N33E123", "N33E126", "N33E129", "N36E123", "N36E126", "N36E129"]
WC_URL = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_{}_Map.tif"
WC_PIXELS = 3600  # per 3-degree tile: 3 arc-second (~90 m) pixels


def get(url: str, dst: Path) -> None:
    if dst.exists() and dst.stat().st_size > 0:
        print(f"  cached  {dst.name}")
        return
    print(f"  fetch   {dst.name} <- {url}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(dst.suffix + ".part")
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=600) as r, open(tmp, "wb") as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)
    tmp.replace(dst)


def _dods_block(url: str, ny: int, nx: int):
    """One DAP2 binary response: DDS text, "Data:\\n", then XDR arrays (count, count, big-endian values) z, lat, lon."""
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=300) as r:
                b = r.read()
            break
        except Exception as e:  # flaky server: retry
            if attempt == 3:
                raise
            print(f"          retry ({e})")
    k = b.index(b"\nData:\n") + len(b"\nData:\n")
    n, = struct.unpack(">I", b[k:k + 4])
    assert n == ny * nx, (n, ny, nx)
    z = np.frombuffer(b, dtype=">f4", count=n, offset=k + 8).astype(np.float32).reshape(ny, nx)
    k += 8 + 4 * n
    lat = np.frombuffer(b, dtype=">f8", count=ny, offset=k + 8).astype(np.float64)
    k += 8 + 8 * ny
    lon = np.frombuffer(b, dtype=">f8", count=nx, offset=k + 8).astype(np.float64)
    return z, lat, lon


def fetch_etopo(dst: Path) -> None:
    if dst.exists():
        print(f"  cached  {dst.name}")
        return
    lat0, lat1, lon0, lon1 = ETOPO_WINDOW
    i0, i1 = round((lat0 - 30) * 240), round((lat1 - 30) * 240) - 1
    j0, j1 = round((lon0 - 120) * 240), round((lon1 - 120) * 240) - 1
    print(f"  fetch   {dst.name} <- {ETOPO_URL} rows {i0}..{i1}, cols {j0}..{j1}")
    zs, lats = [], []
    step = 120  # the server drops responses much past ~1 MB, so fetch in row blocks
    for a in range(i0, i1 + 1, step):
        b_ = min(i1, a + step - 1)
        z, lat, lon = _dods_block(f"{ETOPO_URL}?z[{a}:1:{b_}][{j0}:1:{j1}]", b_ - a + 1, j1 - j0 + 1)
        zs.append(z)
        lats.append(lat)
    z, lat = np.vstack(zs), np.concatenate(lats)
    np.savez_compressed(dst, z=z, lat=lat, lon=lon)
    print(f"          {z.shape[0]}x{z.shape[1]}, lat {lat[0]:.4f}..{lat[-1]:.4f}, lon {lon[0]:.4f}..{lon[-1]:.4f}, z {z.min():.0f}..{z.max():.0f} m")


def fetch_worldcover(folder: Path) -> None:
    import rasterio
    from rasterio.enums import Resampling

    folder.mkdir(parents=True, exist_ok=True)
    for t in WC_TILES:
        dst = folder / f"{t}.npz"
        if dst.exists():
            print(f"  cached  worldcover/{dst.name}")
            continue
        url = WC_URL.format(t)
        print(f"  fetch   worldcover/{dst.name} <- {url} (decimated to {WC_PIXELS}px)")
        with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR"), rasterio.open("/vsicurl/" + url) as ds:
            a = ds.read(1, out_shape=(WC_PIXELS, WC_PIXELS), resampling=Resampling.nearest)
            b = ds.bounds
        np.savez_compressed(dst, cls=a, bounds=np.array([b.left, b.bottom, b.right, b.top]))


# Copernicus Global Land Service LC100 v3 (2019) forest-type layer (CC BY 4.0), ~100 m, a tiled BigTIFF on Zenodo:
# 0 unknown, 1 evergreen needleleaf, 2 evergreen broadleaf, 3 deciduous needleleaf, 4 deciduous broadleaf, 5 mixed.
FOREST_URL = ("https://zenodo.org/records/3939050/files/"
              "PROBAV_LC100_global_v3.0.1_2019-nrt_Forest-Type-layer_EPSG-4326.tif?download=1")
FOREST_WINDOW = (124.0, 33.0, 132.0, 39.0)  # lon0, lat0, lon1, lat1


def fetch_forest_type(dst: Path) -> None:
    import urllib.parse
    import rasterio
    from rasterio.windows import from_bounds

    if dst.exists():
        print(f"  cached  {dst.name}")
        return
    print(f"  fetch   {dst.name} <- {FOREST_URL} window {FOREST_WINDOW}")
    u = "/vsicurl?use_head=no&max_retry=5&url=" + urllib.parse.quote(FOREST_URL, safe="")
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_USERAGENT=UA["User-Agent"]), rasterio.open(u) as ds:
        win = from_bounds(*FOREST_WINDOW, ds.transform).round_offsets().round_lengths()
        a = ds.read(1, window=win)
        t = ds.window_transform(win)
    h, w = a.shape
    bounds = np.array([t.c, t.f + t.e * h, t.c + t.a * w, t.f])  # left, bottom, right, top
    np.savez_compressed(dst, ft=a, bounds=bounds)
    print(f"          {w}x{h}, classes {np.unique(a).tolist()}")


# Islands far smaller than a hex that the map keeps by exception (kr/build.py FORCED_ISLANDS): their land cover is read
# at WorldCover's full 10 m, since the ~90 m read keeps only a handful of pixels on them.
FORCED_WINDOWS = {"독도": ((131.860, 37.236, 131.875, 37.247), "N36E129")}


def fetch_forced_windows(folder: Path) -> None:
    import rasterio
    from rasterio.windows import from_bounds

    folder.mkdir(parents=True, exist_ok=True)
    for name, (bb, tile) in FORCED_WINDOWS.items():
        dst = folder / f"{name}.npz"
        if dst.exists():
            print(f"  cached  {folder.name}/{dst.name}")
            continue
        print(f"  fetch   {folder.name}/{dst.name} <- {WC_URL.format(tile)} window {bb} (full 10 m)")
        with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR"), rasterio.open("/vsicurl/" + WC_URL.format(tile)) as ds:
            a = ds.read(1, window=from_bounds(*bb, ds.transform))
        np.savez_compressed(dst, cls=a)


def main() -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    for name, url in FILES.items():
        get(url, RAW / name)
    fetch_etopo(RAW / "etopo15s.npz")
    fetch_worldcover(RAW / "worldcover")
    fetch_forest_type(RAW / "forest_type.npz")
    fetch_forced_windows(RAW / "worldcover_forced")
    print("done:", RAW)


if __name__ == "__main__":
    sys.exit(main())
