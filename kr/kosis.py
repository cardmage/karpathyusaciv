"""Keyless KOSIS table download through the KOSIS web viewer (statHtml), cached as CSV under data/raw/econ.

The official KOSIS OpenAPI needs a key; the viewer's own endpoints (statHtmlContent.do → treeInfo.do → html.do) need
only the session cookie a plain GET sets. They are undocumented, so keep the request count low (results are cached).

    rows = table("101", "DT_1B040A3", "M,202611", items=["T20"])   # → [[label1, label2, ..., value1, value2, ...], ...]
Labels are "<code> <name>" strings, as the viewer shows them with dataOpt=cdko.
"""
from __future__ import annotations

import csv
import hashlib
import html
import http.cookiejar
import json
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "data" / "raw" / "econ"
UA = "korea-hexmap/1.0"


def _opener():
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    op.addheaders = [("User-Agent", UA)]
    return op


def _post(op, url, data):
    req = urllib.request.Request(url, data=urllib.parse.urlencode(data).encode())
    req.add_header("Referer", "https://kosis.kr/statHtml/statHtmlContent.do")
    return op.open(req, timeout=300).read()


def viewer_url(org: str, tbl: str) -> str:
    return f"https://kosis.kr/statHtml/statHtml.do?orgId={org}&tblId={tbl}"


def table(org: str, tbl: str, prd: str, items=None, only=None, codelens=None, maxlvl=9) -> list[list[str]]:
    """Fetch (or read from cache) one KOSIS table for one period. only: codes; a class holding any of them is
    restricted to those. codelens: keep only first-class codes whose length is in this set."""
    CACHE.mkdir(parents=True, exist_ok=True)
    sig = "" if not (items or only or codelens) else "_" + hashlib.sha1(
        repr((sorted(items or []), sorted(only or []), sorted(codelens or []))).encode()).hexdigest()[:6]
    out = CACHE / f"{org}_{tbl}_{prd.replace(',', '')}{sig}.csv"
    manifest = CACHE / "_urls.json"
    urls = json.loads(manifest.read_text(encoding="utf-8")) if manifest.exists() else {}
    if urls.get(out.name) != viewer_url(org, tbl):
        urls[out.name] = viewer_url(org, tbl)
        manifest.write_text(json.dumps(urls, ensure_ascii=False, indent=1), encoding="utf-8")
    if out.exists():
        with open(out, encoding="utf-8", newline="") as f:
            return list(csv.reader(f))
    for attempt in range(3):
        try:
            rows = _fetch(org, tbl, prd, items, set(only or ()), codelens, maxlvl)
            break
        except Exception as e:  # noqa: BLE001 - the viewer is flaky; retry, then give up loudly
            if attempt == 2:
                raise
            print(f"    KOSIS {org}/{tbl} failed ({e}); retrying")
            time.sleep(5)
    with open(out, "w", encoding="utf-8", newline="") as f:
        csv.writer(f).writerows(rows)
    time.sleep(1)
    return rows


def _fetch(org, tbl, prd, items, only, codelens, maxlvl):
    op = _opener()
    op.open(viewer_url(org, tbl) + "&conn_path=I2", timeout=120).read()
    base = dict(orgId=org, tblId=tbl, vwCd="MT_ZTITLE", dbUser="NSI.", language="ko", serverType="service", conn_path="I2")
    t = _post(op, "https://kosis.kr/statHtml/statHtmlContent.do", base).decode("utf-8", "replace")
    i = t.find('<form id="ParamInfo"')
    form = t[i:t.find("</form>", i)]
    d = {}
    for m in re.finditer(r'<input[^>]*type="hidden"[^>]*>', form):
        s = m.group(0)
        n, v = re.search(r'name="([^"]*)"', s), re.search(r'value="([^"]*)"', s)
        if n and n.group(1) not in d:
            d[n.group(1)] = v.group(1) if v else ""
    info = json.loads(re.search(r"var g_jsonStatInfo\s*=\s*'(.*?)';\s*[\r\n]", t, re.S).group(1).replace("\\'", "'"))
    classes = [c["classId"] for c in info["classInfoList"]]
    period_kind, period = prd.split(",")
    all_arr = json.dumps([{"objVarId": c, "ovlSn": str(k + 1)} for k, c in enumerate(classes)])
    class_set = json.dumps([{"objVarId": c, "ovlSn": str(k + 1), "visible": "true"} for k, c in enumerate(classes)])
    dca = [{"objVarId": c["classId"], "data": [x["itmId"] for x in c["itmList"] if x["lvl"] == 1][:1], "classType": 1,
            "classLvlCnt": 1} for c in info["classInfoList"]]
    tree = _post(op, "https://kosis.kr/statHtml/treeInfo.do", dict(
        d, defaultItmArr=json.dumps([{"data": [info["itemInfo"]["itmList"][0]["itmId"]]}]),
        defaultClassArr=json.dumps(dca), defaulPeriodArr=json.dumps({period_kind: [int(period)]}),
        classAllArr=all_arr, classSet=class_set, periodStr=period_kind)).decode("utf-8", "replace")
    codes: dict = {}
    for m in re.finditer(r'"title":"[^"]*","lvl":(\d+),"orgId":"[^"]*","tblId":"[^"]*",(.*?)"children"', tree):
        seg = m.group(2)

        def g(k):
            r = re.search(r'"%s":("?)([^",]*)\1' % k, seg)
            return r.group(2) if r else None
        codes.setdefault(g("objVarId"), []).append({"lvl": int(m.group(1)), "itmId": g("itmId")})
    fl = [{"targetId": "PRD", "targetValue": "", "prdValue": prd + ",@"}]
    its = items or [x["itmId"] for x in codes.get(info["itemInfo"]["itmId"], [])]
    fl += [{"targetId": "ITM_ID", "targetValue": x, "prdValue": ""} for x in its]
    for k, c in enumerate(classes):
        restricted = [x["itmId"] for x in codes[c] if x["itmId"] in only]
        vals = restricted or [x["itmId"] for x in codes[c] if x["lvl"] <= maxlvl and
                              (k > 0 or not codelens or len(x["itmId"]) in codelens)]
        fl += [{"targetId": f"OV_L{k + 1}_ID", "targetValue": x, "prdValue": ""} for x in vals]
    d.update(fieldList=json.dumps(fl), dataOpt="cdko", startNum="1", endNum="1000000", expDash="N", smblYn="N",
             periodStr=period_kind, rowAxis=",".join(classes), colAxis="TIME,ITEM", classAllArr=all_arr,
             classSet=class_set)
    jj = json.loads(_post(op, "https://kosis.kr/statHtml/html.do", d))
    if jj.get("errMsg"):
        raise RuntimeError(f"KOSIS {jj.get('errCode')}: {jj.get('errMsg')}")
    tt = "".join(x for x in jj.get("result", []) if x)
    body = tt[tt.find("<tbody"):]
    rows, last = [], []
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", body, re.S):
        rh = [html.unescape(x).strip() for x in re.findall(r"<td class='[^']*trHeader[^']*' title='([^']*)'", tr)]
        vals = [html.unescape(x).strip() for x in re.findall(r"<td class='value[^']*' title='([^']*)'", tr)]
        if not vals:
            continue
        if len(rh) < len(classes):
            rh = last[:len(classes) - len(rh)] + rh
        last = rh
        rows.append(rh + vals)
    if not rows:
        raise RuntimeError(f"KOSIS {org}/{tbl} {prd}: no rows")
    return rows


def num(s: str):
    s = (s or "").replace(",", "").strip()
    try:
        return float(s)
    except ValueError:
        return None


def split_label(s: str) -> tuple[str, str]:
    code, _, name = s.partition(" ")
    return code, name.strip()
