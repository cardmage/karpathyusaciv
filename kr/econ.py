"""Korean economic statistics per 시군구 / 시도, from keyless KOSIS tables (see kosis.py), joined to the map's codes.

Tables (all fetched through kosis.table, cached under data/raw/econ):
  population      101/DT_1B040A3   주민등록인구, 2026-11 and 2025-11 (current 5-digit codes, incl. 일반구)
  age             101/DT_1B04005N  주민등록 5세별 인구, 2026-11
  grdp_sido       101/DT_1C91      시도 GRDP 2024p (old 통계청 시도 codes)
  grdp_sgg        16 시도 tables   시군구 GRDP 2023 (일반구 cities only at 시 level; codes local → joined by name)
  jobs            118/DT_118N_SAUPM75, 78   사업체노동실태현황 2024, workers by KSIC section at the workplace
  lfs             101/DT_1ES3A01S  지역별고용조사 2026 상반기: 취업자, 고용률, 실업률 (residence)
                  101/DT_1DA7004S  경제활동인구조사 2026.10, for 세종 only (not in the 시군구 survey)
  lfs_industry    101/DT_1ES3A30S  지역별고용조사 2026 상반기: 취업자 by 7 industry groups (residence)
  wage            133/DT_133001N_4215  근로소득 연말정산 2024 (주소지), 급여총계

A "unit" is the set of map 시군구 one table row covers: one 시군구, or every 일반구 of a 시 when the table reports
only the 시, or the single 시군구 of 세종 when only the 시도 row exists. Values are summed over units inside an area.
"""
from __future__ import annotations

import re
from collections import defaultdict

import kosis

PERIOD_POP, PERIOD_POP_PREV = "M,202611", "M,202511"
POP_YEARS = [2025, 2026]
GRDP_SGG_TABLES = [("201", "DT_201012_D040027", "11"), ("202", "DT_F10107", "26"), ("203", "DT_2020Y22GRDP1", "27"),
                   ("204", "DT_2020Y23GRDP1", "28"), ("205", "DT_2020Y24GRDP1", "12"), ("206", "DT_2020Y25GRDP1", "30"),
                   ("207", "DT_GRDP_2020_01", "31"), ("210", "DT_GRDP004_2020", "41"), ("211", "DT_2020Y32GRDP1", "51"),
                   ("212", "DT_2020Y33GRDP1", "43"), ("213", "DT_2020Y34GRDP1", "44"), ("214", "DT_2020Y35GRDP1", "52"),
                   ("215", "DT_2020Y36GRDP1", "12"), ("216", "DT_GRDP202037_01", "47"), ("217", "DT_2020Y38GRDP1", "48"),
                   ("218", "DT_2020GRDP39_01", "50")]
JOBS_TABLES = [("118", "DT_118N_SAUPM75"), ("118", "DT_118N_SAUPM78")]
SECTIONS = "ABCDEFGHIJKLMNPQRS"
JOBS_ONLY = ["15118SIZES_0700", "INDUSTRY_11S0"] + ["INDUSTRY_11S" + c for c in SECTIONS]
# KSIC section → usaciv industry key (labels in INDUSTRY_LABELS). D+E share "utilities"; O (public administration),
# T and U are not in the survey.
SECTION_KEY = {"A": "agriculture", "B": "mining", "C": "manufacturing", "D": "utilities", "E": "utilities",
               "F": "construction", "G": "retail", "H": "transportation", "I": "accommodation", "J": "information",
               "K": "finance", "L": "real_estate", "M": "professional", "N": "admin", "P": "education", "Q": "health",
               "R": "arts", "S": "other"}
INDUSTRY_LABELS = {
    "agriculture": "농업, 임업 및 어업", "mining": "광업", "manufacturing": "제조업",
    "utilities": "전기·가스·수도·폐기물", "construction": "건설업", "retail": "도매 및 소매업",
    "transportation": "운수 및 창고업", "accommodation": "숙박 및 음식점업", "information": "정보통신업",
    "finance": "금융 및 보험업", "real_estate": "부동산업", "professional": "전문, 과학 및 기술 서비스업",
    "admin": "사업시설 관리·사업 지원", "education": "교육 서비스업", "health": "보건업 및 사회복지 서비스업",
    "arts": "예술, 스포츠 및 여가", "other": "협회·수리·개인 서비스업",
}
# old 통계청 시도 codes (GRDP, 고용 tables) → map 시도 codes; 광주(24) and 전남(36) are now 전남광주통합특별시 (12)
OLD_SIDO = {"11": "11", "21": "26", "22": "27", "23": "28", "24": "12", "25": "30", "26": "31", "29": "36", "31": "41",
            "32": "51", "33": "43", "34": "44", "35": "52", "36": "12", "37": "47", "38": "48", "39": "50"}
SIDO_NAMES = {
    "서울": "11", "서울시": "11", "서울특별시": "11", "부산": "26", "부산광역시": "26", "대구": "27", "대구광역시": "27",
    "인천": "28", "인천광역시": "28", "광주": "12", "광주광역시": "12", "대전": "30", "대전광역시": "30",
    "울산": "31", "울산광역시": "31", "세종": "36", "세종시": "36", "세종특별자치시": "36", "경기": "41", "경기도": "41",
    "강원": "51", "강원도": "51", "강원특별자치도": "51", "충북": "43", "충청북도": "43", "충남": "44", "충청남도": "44",
    "전북": "52", "전라북도": "52", "전북특별자치도": "52", "전남": "12", "전라남도": "12", "전남광주통합특별시": "12",
    "경북": "47", "경상북도": "47", "경남": "48", "경상남도": "48", "제주": "50", "제주도": "50", "제주특별자치도": "50",
}


# 2026 인천 개편: 중구·동구·서구 → 제물포구·영종구·서해구·검단구. Older tables report the old 구; their rows go to
# the union of the new ones.
REMAP = {("28", n): ("제물포구", "영종구", "서해구", "검단구") for n in ("중구", "동구", "서구")}


def _ilban_city(name: str) -> str | None:
    """'수원시장안구' → '수원시' (a 일반구 of a 시); None for other names."""
    m = re.fullmatch(r"(.+?시)(.+구)", name)
    return m.group(1) if m else None


class Units:
    """Resolves (시도 code, name) from a table row to the set of map 시군구 indices it covers."""

    def __init__(self, sggs: list, sgg_names: dict, sgg_sido: dict):
        self.sggs = sggs
        self.by_name = defaultdict(list)          # (sido, name) → [k]
        self.by_city = defaultdict(list)          # (sido, 시 name) → [k] (일반구)
        self.global_name = defaultdict(list)      # name → [k]
        self.sido_sggs = defaultdict(list)
        for k, s in enumerate(sggs):
            sd, nm = sgg_sido[s], sgg_names[s]
            self.by_name[(sd, nm)].append(k)
            self.global_name[nm].append(k)
            self.sido_sggs[sd].append(k)
            city = _ilban_city(nm)
            if city:
                self.by_city[(sd, city)].append(k)

    def resolve(self, sido: str, name: str) -> tuple | None:
        name = re.sub(r"\(.*?\)", "", name).strip().replace(" ", "")      # '미추홀구(남구)' → '미추홀구'
        key = (sido, name)
        if key in REMAP:
            return tuple(sorted(k for nm in REMAP[key] for k in self.by_name.get((sido, nm), [])))
        if key in self.by_name:
            return tuple(self.by_name[key])
        if key in self.by_city:
            return tuple(self.by_city[key])
        if len(self.global_name.get(name, [])) == 1:       # moved between 시도 (군위군: 경북 → 대구, 2023)
            return tuple(self.global_name[name])
        return None


def _accumulate(store: dict, unit: tuple, field: str, value):
    if value is None:
        return
    rec = store.setdefault(unit, {})
    rec[field] = rec.get(field, 0) + value


def load(sggs: list, sgg_names: dict, sgg_sido: dict, sidos: list) -> dict:
    units = Units(sggs, sgg_names, sgg_sido)
    unit_vals: dict = {}       # unit → {field: value}
    sido_vals = {s: {} for s in sidos}
    unmatched = defaultdict(list)
    n = kosis.num

    # --- population (current codes; old 광주 29xxx / 전남 46xxx in 2025 resolved by name inside 시도 12)
    code_index = {s: k for k, s in enumerate(sggs)}
    sgg_pop = [None] * len(sggs)
    sgg_pop_prev = [None] * len(sggs)
    nation = {}
    for prd, target, field in [(PERIOD_POP, sgg_pop, "pop"), (PERIOD_POP_PREV, sgg_pop_prev, "pop_prev")]:
        for row in kosis.table("101", "DT_1B040A3", prd, items=["T20"]):
            code, name = kosis.split_label(row[0])
            v = n(row[1])
            if code == "00":
                nation[field] = v
            elif len(code) == 2:
                sd = {"29": "12", "46": "12", "42": "51", "45": "52"}.get(code, code)
                if sd in sido_vals:
                    sido_vals[sd][field] = sido_vals[sd].get(field, 0) + v
            elif code in code_index:
                target[code_index[code]] = v
            elif len(code) == 5 and code[:2] in ("29", "46"):
                u = units.resolve("12", name)
                if u and len(u) == 1:
                    target[u[0]] = v
    # --- age: share 65+
    tot, old = defaultdict(float), defaultdict(float)
    for row in kosis.table("101", "DT_1B04005N", PERIOD_POP, items=["T2"], codelens={2, 5}):
        code = kosis.split_label(row[0])[0]
        band = kosis.split_label(row[1])[0]
        v = n(row[2]) or 0
        if band == "0":
            tot[code] += v
        elif band.isdigit() and int(band) > 65:      # bands are labelled by their upper bound: 70 = 65–69세
            old[code] += v
    sgg_age65 = [round(old[s] / tot[s], 4) if tot.get(s) else None for s in sggs]
    for s in sidos:
        if tot.get(s):
            sido_vals[s]["age65"] = old[s] / tot[s]
    nation["age65"] = old["00"] / tot["00"] if tot.get("00") else None

    # --- GRDP: 시도 2024p
    for row in kosis.table("101", "DT_1C91", "Y,2024", items=["T1"]):
        code, _ = kosis.split_label(row[0])
        ind = kosis.split_label(row[1])[0]
        if ind != "Z10":
            continue
        v = n(row[2])
        if code == "00":
            nation["gdp"] = v * 1e6
        elif code in OLD_SIDO:
            sd = OLD_SIDO[code]
            sido_vals[sd]["gdp"] = sido_vals[sd].get("gdp", 0) + v * 1e6
    # --- GRDP: 시군구 2023 (first row of each table is the 시도 itself)
    for org, tbl, sd in GRDP_SGG_TABLES:
        rows = [r for r in kosis.table(org, tbl, "Y,2023") if "지역내총생산" in r[0] + r[1]]
        for k, row in enumerate(rows):
            reg = row[1] if "지역내총생산" in row[0] else row[0]
            name = kosis.split_label(reg)[1]
            if k == 0 or name in SIDO_NAMES:
                continue
            u = units.resolve(sd, name)
            if u is None:
                unmatched["grdp"].append(f"{sd} {name}")
                continue
            _accumulate(unit_vals, u, "gdp", n(row[2]) * 1e6)
    # 세종 has one 시군구 and only a 시도 row everywhere
    sejong = tuple(units.sido_sggs["36"])

    # --- workers by KSIC section at the workplace (사업체노동실태현황 2024)
    for org, tbl in JOBS_TABLES:
        sd = None
        for row in kosis.table(org, tbl, "Y,2024", items=["16118ED_9A"], only=JOBS_ONLY):
            name = kosis.split_label(row[0])[1]
            sec = kosis.split_label(row[1])[0].replace("INDUSTRY_11S", "")
            v = n(row[3])
            if name in SIDO_NAMES:
                sd = SIDO_NAMES[name]
                target = sido_vals[sd]
                if sd == "36":
                    _add_jobs(unit_vals.setdefault(sejong, {}), sec, v)
                _add_jobs(target, sec, v)
                continue
            u = units.resolve(sd, name)
            if u is None:
                if sec == "0":
                    unmatched["jobs"].append(f"{sd} {name}")
                continue
            _add_jobs(unit_vals.setdefault(u, {}), sec, v)
    # --- 지역별고용조사 (residence): employed, employment rate, unemployment; agriculture/production workers
    def lfs_unit(label_cell):
        """'1101 서울 종로구' / '3101 수원시' (4-digit code: old 시도 code + serial) → unit."""
        code, label = kosis.split_label(label_cell)
        sd = OLD_SIDO.get(code[:2])
        first, _, rest = label.partition(" ")
        name = rest if first in SIDO_NAMES and rest else label
        u = units.resolve(sd, name) if sd else None
        return sejong if u is None and sd == "36" else u

    for row in kosis.table("101", "DT_1ES3A01S", "H,202601", items=["T1", "T2", "T3", "T4", "T7", "T8"]):
        u = lfs_unit(row[0])
        if u is None:
            unmatched["lfs"].append(row[0])
            continue
        pop15, active, employed, unemployed, emp_rate, unemp_rate = (n(x) for x in row[1:7])
        rec = unit_vals.setdefault(u, {})
        for f, v in (("pop15", pop15), ("active", active), ("employed", employed), ("unemployed", unemployed)):
            if v is not None:
                rec[f] = rec.get(f, 0) + v * 1000
        rec["lfs_rows"] = rec.get("lfs_rows", 0) + 1
        if rec["lfs_rows"] == 1:            # published rates; recomputed from the counts below when rows were merged
            rec.update(emp_rate=emp_rate, unemp_rate=unemp_rate)
        else:
            rec.update(emp_rate=100 * rec["employed"] / rec["pop15"], unemp_rate=100 * rec["unemployed"] / rec["active"])
    # 세종 is not in the 시군구 survey: 경제활동인구조사 by 시도 (101/DT_1DA7004S, 2026.10) instead
    if "pop15" not in unit_vals.get(sejong, {}):
        for row in kosis.table("101", "DT_1DA7004S", "M,202610"):
            if kosis.split_label(row[0])[1] == "세종특별자치시":
                pop15, active, employed, unemployed = (n(x) * 1000 for x in row[1:5])
                unit_vals.setdefault(sejong, {}).update(pop15=pop15, active=active, employed=employed,
                                                        unemployed=unemployed, emp_rate=n(row[8]), unemp_rate=n(row[7]),
                                                        lfs_rows=1)
    for row in kosis.table("101", "DT_1ES3A30S", "H,202601"):
        grp = kosis.split_label(row[1])[0]
        if grp not in ("01",):
            continue
        u = lfs_unit(row[0])
        if u is None:
            continue
        v = n(row[2])
        rec = unit_vals.setdefault(u, {})
        rec["farm_workers"] = rec.get("farm_workers", 0) + (v or 0) * 1000      # "-" = under 500 → 0
    # --- wage income (NTS 2024, by address): total pay / people
    sd = None
    for row in kosis.table("133", "DT_133001N_4215", "Y,2024", only=["B01"]):
        code, name = kosis.split_label(row[0])
        people, amount = n(row[2]), n(row[3])
        if code == "A00":
            nation["wage_pp"] = amount * 1e6 / people
            continue
        if len(code) == 3:
            sd = SIDO_NAMES.get(name)
            if sd:
                sido_vals[sd]["wage_people"] = sido_vals[sd].get("wage_people", 0) + people
                sido_vals[sd]["wage_amount"] = sido_vals[sd].get("wage_amount", 0) + amount * 1e6
                if sd == "36":
                    rec = unit_vals.setdefault(sejong, {})
                    rec["wage_people"], rec["wage_amount"] = people, amount * 1e6
            continue
        u = units.resolve(sd, name) if sd else None
        if u is None:
            unmatched["wage"].append(f"{sd} {name}")
            continue
        _accumulate(unit_vals, u, "wage_people", people)
        _accumulate(unit_vals, u, "wage_amount", amount * 1e6)
    if "36" in sido_vals and sido_vals["36"].get("gdp"):
        unit_vals.setdefault(sejong, {})["gdp"] = sido_vals["36"]["gdp"]   # 2024 시도 figure (no 2023 시군구 table)

    for kind, names in unmatched.items():
        print(f"    econ: {len(names)} unmatched {kind} rows: {', '.join(names[:8])}{' …' if len(names) > 8 else ''}")
    return {"units": unit_vals, "sido": sido_vals, "nation": nation, "sgg_pop": sgg_pop, "sgg_pop_prev": sgg_pop_prev,
            "sgg_age65": sgg_age65}


def _add_jobs(rec: dict, sec: str, v):
    if v is None:
        return
    if sec == "0":
        rec["jobs_total"] = rec.get("jobs_total", 0) + v
        return
    key = SECTION_KEY.get(sec)
    if key:
        jobs = rec.setdefault("jobs", {})
        jobs[key] = jobs.get(key, 0) + v


def area_sum(econ: dict, members: set, field: str):
    """Sum a unit field over units lying inside `members` (a set of 시군구 indices). None if no unit has it."""
    vals = [v[field] for u, v in econ["units"].items() if v.get(field) is not None and set(u) <= members]
    return sum(vals) if vals else None


def area_jobs(econ: dict, members: set) -> dict:
    out: dict = {}
    for u, v in econ["units"].items():
        if v.get("jobs") and set(u) <= members:
            for k, x in v["jobs"].items():
                out[k] = out.get(k, 0) + x
    return out


def unit_of(econ: dict, k: int, field: str):
    """The unit covering 시군구 k that carries `field`, as (unit, value)."""
    for u, v in econ["units"].items():
        if k in u and v.get(field) is not None:
            return u, v[field]
    return None, None
