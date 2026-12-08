// Knowledge advisor: degrees, broadband and the Science yield.
import { esc, fin, ratio, colorScale, robustDomain, RAMPS } from "../core/util.js";
import { money, pct, int, count3, fmtShort } from "../core/fmt.js";
import { barList, histogram, rampLegend } from "../core/charts.js";
import { createTable } from "../core/table.js";
import { createScatter } from "../core/scatter.js";
import { section, tiles, segmented, mapPicker, frameBtn, sourcesHtml, topBy } from "../core/view.js";
import { rowsHighlight } from "../core/data.js";
import { scienceLens } from "../core/lenses.js";

const METRO_MIN = 250000;

export function mount(ctx) {
  const { app, data, el, link } = ctx;
  const n = data.nat;
  const nation = app.data.nation;
  const { metros, counties } = data.levels;
  const sci = nation.yields?.find((y) => y.key === "science");
  const usSci = n.yields?.science;
  const usShare = ratio(usSci, n.employed);
  const wavg = (k) => {
    if (!counties) return null;
    let a = 0, w = 0;
    for (const r of counties.rows) if (fin(r.v[k]) && fin(r.v.population)) { a += r.v[k] * r.v.population; w += r.v.population; }
    return w ? a / w : null;
  };

  el.insertAdjacentHTML("beforeend", tiles([
    { label: "과학 종사자", value: count3(usSci), sub: `취업자의 ${pct(usShare)}`, color: sci?.color },
    { label: "학위 소지자", value: pct(wavg("bachelors")), sub: "25세 이상 성인, 학사 이상" },
    { label: "초고속 인터넷", value: pct(wavg("broadband")), sub: "가입 가구 비율" },
  ]));

  // --- the map: degrees by default (the scatter's x axis), or the Science yield's share by metro ----------------
  const mapRow = document.createElement("div");
  mapRow.className = "adv-sec adv-mapsec";
  el.appendChild(mapRow);
  const picker = mapPicker(ctx, mapRow, {
    value: counties ? "bachelors" : "science",
    options: [
      ...(counties ? [{ value: "bachelors", label: "학위", lens: () => "bachelors" }] : []),
      { value: "science", label: "과학 일자리", lens: () => scienceLens(data) },
      ...(counties ? [{ value: "broadband", label: "초고속 인터넷", lens: () => "broadband" }] : []),
      { value: "terrain", label: "지형", lens: () => null },
    ],
  });

  // --- science yield --------------------------------------------------------------------------------------------
  const sBody = section(el, { title: "과학 산출", note: `${esc(sci?.description || "전문·과학·기술 서비스업과 정보통신업 종사자.")} 비율 순위에는 인구 ${count3(METRO_MIN)}명 이상 도시권만 넣습니다.` });
  const sHost = document.createElement("div");
  let mode = "share";
  segmented(sBody, { label: "순위 기준", value: mode, options: [{ value: "share", label: "일자리 비율" }, { value: "abs", label: "종사자 수" }], onChange: (v) => { mode = v; drawSci(); } });
  const sMap = document.createElement("button");
  sMap.type = "button";
  sMap.className = "adv-mini";
  sMap.textContent = "지도를 과학 일자리로 칠하기";
  sMap.addEventListener("click", () => picker.set("science"));
  sBody.querySelector(".adv-seg")?.after(sMap);
  sBody.appendChild(sHost);
  const share = (r) => ratio(r.v.y_science, r.v.employed);
  function drawSci() {
    sHost.innerHTML = "";
    const list = mode === "abs" ? topBy(metros.rows, (r) => r.v.y_science, { n: 12 }) : topBy(metros.rows, share, { n: 12, min: METRO_MIN });
    barList(sHost, {
      rank: true, ariaLabel: "과학 선도 도시권",
      rows: list.map((x) => ({ key: x.r.key, label: x.r.name, sub: mode === "abs" ? pct(share(x.r)) : `전국의 ×${(share(x.r) / usShare).toFixed(2)}`, value: x.v, text: mode === "abs" ? count3(x.v) : pct(x.v), color: sci?.color, row: x.r })),
      onHover: (r) => link.hover(r ? rowsHighlight(metros, [r.row]) : null),
      onClick: (r) => metros.focus(r.row),
    });
  }
  drawSci();

  if (!counties) {
    el.insertAdjacentHTML("beforeend", `<p class="adv-empty pad">counties.json이 만들어지지 않아 시군구 차트가 없습니다.</p>`);
    el.insertAdjacentHTML("beforeend", sourcesHtml(data, ["acs_1yr"], []));
    return {};
  }

  // --- degrees vs income ----------------------------------------------------------------------------------------
  const dBody = section(el, { title: "학위와 소득", note: "학사 이상 학위를 가진 성인 비율과 가구 소득 중앙값을 비교합니다. 색은 초고속 인터넷입니다. 드래그해서 고르고, 지도에 마우스를 올리면 해당 지역을 찾습니다." });
  const dCtl = document.createElement("div");
  dCtl.className = "adv-row";
  dBody.appendChild(dCtl);
  let level = "counties";
  segmented(dCtl, { label: "지역", value: level, options: [{ value: "counties", label: "시군구" }, { value: "metros", label: "도시권" }], onChange: (v) => { level = v; drawDeg(); } });
  const lv = () => data.levels[level];
  const inc = (r) => (level === "counties" ? r.v.income : r.v.median_income);
  const bbDom = robustDomain(counties.rows.map((r) => r.v.broadband), 0.02) || [0.7, 0.95];
  const bbColor = colorScale({ type: "seq", domain: bbDom, ramp: RAMPS.seq });
  const scatter = createScatter(dBody, {
    height: 300, points: [],
    x: { label: "학위 소지 성인", fmt: (v) => fmtShort("pct", v) },
    y: { label: "가구 소득 중앙값", fmt: money, log: true },
    size: { label: "인구", fmt: count3, max: 14, min: 1.4 },
    color: (c) => bbColor(c), colorLabel: "초고속 인터넷", colorFmt: (v) => pct(v),
    onHover: (p) => link.hover(p ? rowsHighlight(lv(), [p.row]) : null),
    onClick: (p) => lv().focus(p.row),
    onBrush: (set) => {
      const sel = set ? lv().rows.filter((r) => set.has(r.key)) : [];
      link.base(sel.length ? rowsHighlight(lv(), sel, { dim: true }) : null, { frame: sel.length > 1 });
      selInfo.innerHTML = sel.length ? `${level === "counties" ? "시군구" : "도시권"} <b>${int(sel.length)}</b>곳 · ${count3(sel.reduce((a, r) => a + (r.v.population || 0), 0))}명 ${frameBtn()}<button type="button" class="adv-mini" data-clear>지우기</button>` : "";
    },
  });
  dBody.insertAdjacentHTML("beforeend", rampLegend({ ramp: RAMPS.seq, domain: bbDom, fmt: (v) => fmtShort("pct", v), label: "초고속 인터넷 가입 가구" }));
  const selInfo = document.createElement("div");
  selInfo.className = "adv-brushinfo";
  dBody.appendChild(selInfo);
  const clearSel = () => { scatter.setSelected(null); link.base(null); selInfo.innerHTML = ""; };
  selInfo.addEventListener("click", (e) => { if (e.target.closest("[data-clear]")) clearSel(); });
  function drawDeg() {
    clearSel();
    const rows = lv().rows;
    scatter.update({
      points: rows.map((r) => ({ key: r.key, x: r.v.bachelors, y: inc(r), s: r.v.population, c: r.v.broadband, label: r.name, sub: r.sub, row: r })),
      labels: topBy(rows, (r) => r.v.population, { n: 6 }).map((x) => x.r.key),
    });
  }
  drawDeg();

  // --- broadband ------------------------------------------------------------------------------------------------
  const bBody = section(el, { title: "누가 인터넷에서 소외되나", note: "어떤 형태로든 초고속 인터넷(케이블, 광통신, DSL, 위성, 휴대전화 데이터 요금제)에 가입한 가구 비율로 본 시군구입니다. 막대에 마우스를 올리면 해당 시군구가 윤곽으로 표시됩니다." });
  const bHost = document.createElement("div");
  bBody.appendChild(bHost);
  const bbHist = histogram(bHost, {
    values: counties.rows.map((r) => ({ key: r.key, v: r.v.broadband })), bins: 30, domain: [0.5, 1], height: 120,
    fmt: (v) => fmtShort("pct", v), unitLabel: "시군구", label: "시군구 초고속 인터넷 가입률 히스토그램",
    colorOf: (_, t) => colorScale({ type: "seq", domain: [0, 1], ramp: RAMPS.seq })(t),
    onHover: (bin) => link.hover(bin ? rowsHighlight(counties, bin.keys.map((k) => counties.byKey.get(k)), { dim: true }) : null),
  });
  createTable(bBody, {
    caption: "시군구 초고속 인터넷", rank: true, maxHeight: 240, search: "시군구 검색",
    rows: counties.rows.filter((r) => fin(r.v.broadband)),
    columns: [
      { key: "name", label: "시군구", align: "l", value: (r) => r.name, html: (r) => `${esc(r.name)} <span class="sub">${esc(r.sub)}</span>` },
      { key: "population", label: "인구", value: (r) => r.v.population, text: (r) => count3(r.v.population) },
      { key: "broadband", label: "초고속 인터넷", value: (r) => r.v.broadband, text: (r) => pct(r.v.broadband), bar: { max: 1, color: "rgba(74,134,214,.4)" } },
      { key: "bachelors", label: "학위", value: (r) => r.v.bachelors, text: (r) => pct(r.v.bachelors) },
    ],
    sort: { key: "broadband", dir: "asc" },
    onHover: (r) => link.hover(r ? rowsHighlight(counties, [r]) : null),
    onClick: (r) => counties.focus(r),
  });

  el.insertAdjacentHTML("beforeend", sourcesHtml(data, ["acs_1yr", "acs_5yr"], [
    "과학 종사자는 일하는 곳이 아니라 사는 곳 기준(ACS)이며, 산업 전체를 포함합니다 (법률 사무소 접수원은 들어가고, 병원 연구원은 빠집니다).",
    `학위와 초고속 인터넷은 ${esc(data.countyVintage)} 시군구 수치이며, 도시권 값은 소속 시군구의 인구 가중 합산입니다.`,
    "과학 일자리 지도는 도시권·소도시권만 칠합니다 (회색 헥스는 그 바깥). 산출이 작은 지역을 빼는 1년 자료에서 나오기 때문입니다.",
    "초고속 인터넷은 휴대전화 데이터 요금제를 포함한 모든 유료 가입을 뜻합니다: 속도가 아니라 가정의 접근성을 잽니다.",
    ...(data.countiesOffMap ? [`가장 작은 시군구 ${int(data.countiesOffMap)}곳은 헥스 하나보다 작아, 골라도 지도에 윤곽이 그려지지 않습니다.`] : []),
  ]));

  return {
    onMapHover(h) {
      const r = h.cell >= 0 ? lv().rowAtCell(h.cell) : null;
      scatter.setHot(r ? r.key : null);
      const c = h.cell >= 0 ? counties.rowAtCell(h.cell) : null;
      bbHist.setHot(c ? bbHist.binOf(c.v.broadband)?.i ?? null : null);
    },
    onEscape() {
      if (scatter.selected) { clearSel(); return true; }
      return false;
    },
  };
}
