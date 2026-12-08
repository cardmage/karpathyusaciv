"""Open the local Korea site in headless Edge: screenshot several views, collect console errors.

Usage: .venv/Scripts/python kr/check_site.py [base_url] [outdir]
Views use the app's own URL hash (#at=x,y,zoom-multiple / #city=id / #state=fips).
"""
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

base = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8766/"
out = Path(sys.argv[2] if len(sys.argv) > 2 else "shots")
out.mkdir(parents=True, exist_ok=True)
sys.stdout.reconfigure(encoding="utf-8")

site = Path(__file__).resolve().parent.parent / "site_kr" / "data"
cities = {c["id"]: c for c in json.load(open(site / "cities.json", encoding="utf-8"))}
at = lambda cid, z: f"#at={round(cities[cid]['x'])},{round(cities[cid]['y'])},{z}"
world = json.load(open(site / "world.json", encoding="utf-8"))
_g = world["grid"]
_i = next(i for i, c in enumerate(world["county"]) if c >= 0 and world["counties"][c]["geoid"] == "47940"
          and (i % _g["cols"]) == max(j % _g["cols"] for j, cc in enumerate(world["county"]) if cc == c))
_r, _c = divmod(_i, _g["cols"])
DOKDO = (round(3 ** 0.5 * _g["radius"] * (_c + 0.5 * (_r & 1))), round(1.5 * _g["radius"] * _r))  # easternmost 울릉군 hex
VIEWS = [
    ("home", ""),
    ("seoul_mid", at("11", 3)),
    ("seoul_close", at("11", 9)),
    ("busan_mid", at("26", 4)),
    ("jeju", at(next(k for k, c in cities.items() if c["name"] == "제주"), 3)),
    ("palace", at("11", 40)),
    ("dokdo", f"#at={DOKDO[0]},{DOKDO[1]},6"),
    ("lens_forest", "#lens=forest"),
    ("lens_elevation", "#lens=elevation"),
    ("lens_density", "#lens=density"),
    ("lens_income", "#lens=income"),
    ("city_panel", "#city=11"),
    ("city_suwon", "#city=41-수원시"),
    ("state_panel", "#state=41"),
]
IGNORED_404 = {"resources", "infrastructure", "military", "wonders", "trade", "counties",
               "districts", "citizens", "disasters"}

with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=True)
    for name, h in VIEWS:
        page = browser.new_page(viewport={"width": 1600, "height": 1000})
        errs = []
        page.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
        page.on("console", lambda m: errs.append(f"{m.type}: {m.text}")
                if m.type == "error" and "Failed to load resource" not in m.text else None)
        page.on("response", lambda r: errs.append(f"HTTP {r.status} {r.url}")
                if r.status >= 400 and not any(f"/data/{n}.json" in r.url for n in IGNORED_404) else None)
        page.goto(base + h, wait_until="networkidle")
        page.wait_for_timeout(3000)
        if name == "home":     # search must find Hangul names
            page.fill("#search-input", "수원")
            page.wait_for_timeout(500)
            hits = page.locator("#search-results").inner_text().strip().splitlines()
            print("search 수원 →", hits[:4] or "NO RESULTS")
            if not hits:
                errs.append("search: no results for 수원")
            page.screenshot(path=str(out / "search.png"))
            page.fill("#search-input", "")
        page.screenshot(path=str(out / f"{name}.png"))
        print(f"{name:12s} {'OK' if not errs else 'ERRORS'}", *errs, sep="\n  " if errs else "")
        page.close()
    browser.close()
