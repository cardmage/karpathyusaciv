// Prosperity & Housing advisor: income vs home values, poverty, rents and unemployment.
import { esc, fin, colorScale, RAMPS } from "../core/util.js";
import { money, dollars, pct, int, count3, fmtShort } from "../core/fmt.js";
import { barList, histogram, rampLegend } from "../core/charts.js";
import { createTable } from "../core/table.js";
import { createScatter } from "../core/scatter.js";
import { section, tiles, segmented, lensButton, sourcesHtml, topBy, frameBtn } from "../core/view.js";
import { rowsHighlight } from "../core/data.js";

const METRO_MIN = 250000;
const BIG_METRO = 500000;

export function mount(ctx) {
  const { app, data, el, link } = ctx;
  const n = data.nat;
  const { states, metros, counties } = data.levels;

  el.insertAdjacentHTML("beforeend", tiles([
    { label: "소득 중앙값", value: dollars(n.median_income), sub: "가구당" },
    { label: "집값 중앙값", value: money(n.home_value), sub: `소득의 ${(n.home_value / n.median_income).toFixed(1)}배` },
    { label: "실업률", value: pct(n.unemployment), sub: data.vintage },
  ]));

  // --- income vs home value -------------------------------------------------------------------------------------
  const aBody = section(el, { title: "집 한 채의 값", note: "주택 가격 중앙값과 가구 소득 중앙값을 비교합니다. 점선은 소득 3년·5년·8년 치를 나타내며, 그 위로 갈수록 집을 사기 어렵습니다. 사각형을 드래그해서 지역을 고르고, 지도에 마우스를 올리면 여기서 찾습니다." });
  const aCtl = document.createElement("div");
  aCtl.className = "adv-row";
  aBody.appendChild(aCtl);
  let level = counties ? "counties" : "metros";
  segmented(aCtl, { label: "지역", value: level, options: [...(counties ? [{ value: "counties", label: "시군구" }] : []), { value: "metros", label: "도시권" }], onChange: (v) => { level = v; drawAfford(); } });
  for (const [id, label] of [["income", "소득 렌즈"], ["home", "집값 렌즈"]]) {
    const b = lensButton(app, id, label);
    if (b) aCtl.appendChild(b);
  }
  const ratioDomain = [2, 10];
  const ratioColor = colorScale({ type: "seq", domain: ratioDomain, ramp: RAMPS.heat });
  const lv = () => data.levels[level];
  const inc = (r) => (level === "counties" ? r.v.income : r.v.median_income);
  const ratioOf = (r) => (fin(r.v.home_value) && fin(inc(r)) && inc(r) > 0 ? r.v.home_value / inc(r) : null);
  const scatter = createScatter(aBody, {
    height: 310, points: [],
    x: { label: "가구 소득 중앙값", fmt: money, log: true },
    y: { label: "주택 가격 중앙값", fmt: money, log: true },
    size: { label: "인구", fmt: count3, max: 14, min: 1.4 },
    refLines: [{ k: 3, label: "3×" }, { k: 5, label: "5×" }, { k: 8, label: "8×" }],
    color: (c) => ratioColor(c), colorLabel: "집값 ÷ 소득", colorFmt: (v) => `×${(+v).toFixed(1)}`,
    onHover: (p) => { link.hover(p ? rowsHighlight(lv(), [p.row]) : null); affTable.setHot(p ? p.key : null, false); },
    onClick: (p) => lv().focus(p.row),
    onBrush: (set) => {
      const sel = set ? lv().rows.filter((r) => set.has(r.key)) : [];
      link.base(sel.length ? rowsHighlight(lv(), sel, { dim: true }) : null, { frame: sel.length > 1 });
      affTable.setSelected(set);
      selInfo.innerHTML = sel.length ? `${level === "counties" ? "시군구" : "도시권"} <b>${int(sel.length)}</b>곳 선택 · ${count3(sel.reduce((a, r) => a + (r.v.population || 0), 0))}명 ${frameBtn()}<button type="button" class="adv-mini" data-clear>지우기</button>` : "";
    },
  });
  aBody.insertAdjacentHTML("beforeend", rampLegend({ ramp: RAMPS.heat, domain: ratioDomain, fmt: (v) => `×${v}`, label: "집값 ÷ 소득" }));
  const selInfo = document.createElement("div");
  selInfo.className = "adv-brushinfo";
  aBody.appendChild(selInfo);
  const clearSel = () => { scatter.setSelected(null); affTable.setSelected(null); link.base(null); selInfo.innerHTML = ""; };
  selInfo.addEventListener("click", (e) => { if (e.target.closest("[data-clear]")) clearSel(); });
  aBody.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">주택 구매 부담 표</h4>`);
  const affTable = createTable(aBody, {
    caption: "소득 대비 집값", rank: true, maxHeight: 260, rows: [], search: "지역 검색",
    columns: [
      { key: "name", label: "지역", align: "l", value: (r) => r.name, html: (r) => `${esc(r.name)} <span class="sub">${esc(r.sub)}</span>` },
      { key: "inc", label: "소득", value: inc, text: (r) => money(inc(r)) },
      { key: "home", label: "집값", value: (r) => r.v.home_value, text: (r) => money(r.v.home_value) },
      { key: "ratio", label: "배율", value: (r) => ratioOf(r), html: (r) => fin(ratioOf(r)) ? `<span class="dot" style="background:${ratioColor(ratioOf(r))}"></span>×${ratioOf(r).toFixed(1)}` : "–" },
    ],
    sort: { key: "ratio", dir: "desc" },
    onHover: (r) => { link.hover(r ? rowsHighlight(lv(), [r]) : null); scatter.setHot(r ? r.key : null); },
    onClick: (r) => lv().focus(r),
  });
  function drawAfford() {
    clearSel();
    const rows = lv().rows.filter((r) => fin(ratioOf(r)));
    scatter.update({
      points: rows.map((r) => ({ key: r.key, x: inc(r), y: r.v.home_value, s: r.v.population, c: ratioOf(r), label: r.name, sub: r.sub, row: r })),
      labels: topBy(rows, (r) => r.v.population, { n: 6 }).map((x) => x.r.key),
    });
    affTable.setRows(rows);
  }
  drawAfford();

  // --- poverty --------------------------------------------------------------------------------------------------
  let povHist = null;
  if (counties) {
    const pBody = section(el, { title: "빈곤", note: "공식 빈곤선 아래에 있는 사람의 비율로 본 시군구입니다. 막대에 마우스를 올리면 해당 시군구가 윤곽으로 표시되며, 표에 모두 나옵니다." });
    const pCtl = document.createElement("div");
    pCtl.className = "adv-row";
    pBody.appendChild(pCtl);
    const lb = lensButton(app, "poverty", "빈곤 렌즈");
    if (lb) pCtl.appendChild(lb);
    const pHost = document.createElement("div");
    pBody.appendChild(pHost);
    const usPov = (() => {
      let a = 0, w = 0;
      for (const r of counties.rows) if (fin(r.v.poverty) && fin(r.v.population)) { a += r.v.poverty * r.v.population; w += r.v.population; }
      return w ? a / w : null;
    })();
    povHist = histogram(pHost, {
      values: counties.rows.map((r) => ({ key: r.key, v: r.v.poverty, w: r.v.population })), bins: 30, domain: [0, 0.45], height: 120,
      fmt: (v) => fmtShort("pct", v), unitLabel: "시군구", label: "시군구 빈곤율 히스토그램",
      colorOf: (_, t) => colorScale({ type: "seq", domain: [0, 1], ramp: RAMPS.heat })(t),
      markers: fin(usPov) ? [{ v: usPov, label: `전국 ${pct(usPov)}` }] : [],
      onHover: (bin) => link.hover(bin ? rowsHighlight(counties, bin.keys.map((k) => counties.byKey.get(k)), { dim: true }) : null),
    });
    const povTable = createTable(pBody, {
      caption: "시군구 빈곤율", rank: true, maxHeight: 240, rows: counties.rows.filter((r) => fin(r.v.poverty)), search: "시군구 검색",
      columns: [
        { key: "name", label: "시군구", align: "l", value: (r) => r.name, html: (r) => `${esc(r.name)} <span class="sub">${esc(r.sub)}</span>` },
        { key: "population", label: "인구", value: (r) => r.v.population, text: (r) => count3(r.v.population) },
        { key: "poverty", label: "빈곤율", value: (r) => r.v.poverty, text: (r) => pct(r.v.poverty), bar: { max: 0.5, color: "rgba(232,119,74,.4)" } },
        { key: "income", label: "소득", value: (r) => r.v.income, text: (r) => money(r.v.income) },
      ],
      sort: { key: "poverty", dir: "desc" },
      onHover: (r) => link.hover(r ? rowsHighlight(counties, [r]) : null),
      onClick: (r) => counties.focus(r),
    });
    ctx.cleanup(() => povTable.destroy());
  }

  // --- rent -----------------------------------------------------------------------------------------------------
  const rBody = section(el, { title: "도시권별 임대료 부담", note: `임대료 중앙값 × 12 ÷ 가구 소득 중앙값, 인구 ${count3(METRO_MIN)}명 이상 도시권. 두 중앙값의 비율이며, 임차 가구는 보통 중위 가구보다 소득이 적어 실제 부담은 더 큽니다.` });
  const rentRows = (list) => list.map((x) => ({ key: x.r.key, label: x.r.name, sub: `월 ${dollars(x.r.v.median_rent)}`, value: x.v, text: pct(x.v), row: x.r }));
  const rOpts = { onHover: (r) => link.hover(r ? rowsHighlight(metros, [r.row]) : null), onClick: (r) => metros.focus(r.row) };
  const hi = topBy(metros.rows, (r) => r.v.rent_burden, { n: 10, min: METRO_MIN });
  const lo = topBy(metros.rows, (r) => r.v.rent_burden, { n: 5, min: METRO_MIN, asc: true });
  const rmax = Math.max(...hi.map((x) => x.v));
  rBody.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">가장 무거운 곳</h4>`);
  barList(rBody, { ...rOpts, rows: rentRows(hi), max: rmax, ariaLabel: "임대료 부담이 가장 무거운 곳" });
  rBody.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">가장 가벼운 곳</h4>`);
  barList(rBody, { ...rOpts, rows: rentRows(lo), max: rmax, ariaLabel: "임대료 부담이 가장 가벼운 곳" });

  // --- unemployment ---------------------------------------------------------------------------------------------
  const uBody = section(el, { title: "실업률", note: `실업자 ÷ 민간 경제활동인구 (${esc(data.vintage)}). 인구 ${count3(BIG_METRO)}명 이상 도시권.` });
  const uHost = document.createElement("div");
  let uLevel = "states";
  segmented(uBody, { label: "지역", value: uLevel, options: [{ value: "states", label: "시도" }, { value: "metros", label: "큰 도시권" }], onChange: (v) => { uLevel = v; drawU(); } });
  uBody.appendChild(uHost);
  function drawU() {
    uHost.innerHTML = "";
    const lvU = uLevel === "states" ? states : metros;
    const min = uLevel === "states" ? 0 : BIG_METRO;
    const high = topBy(lvU.rows, (r) => r.v.unemployment, { n: 8, min });
    const low = topBy(lvU.rows, (r) => r.v.unemployment, { n: 8, min, asc: true });
    const max = Math.max(...high.map((x) => x.v));
    const mk = (list) => list.map((x) => ({ key: x.r.key, label: x.r.name, sub: uLevel === "metros" ? x.r.sub : "", value: x.v, text: pct(x.v), tone: x.v > n.unemployment * 1.03 ? "bad" : x.v < n.unemployment * 0.97 ? "good" : null, row: x.r }));
    const o = { max, onHover: (r) => link.hover(r ? rowsHighlight(lvU, [r.row]) : null), onClick: (r) => lvU.focus(r.row) };
    uHost.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">가장 높은 곳</h4>`);
    barList(uHost, { ...o, rows: mk(high) });
    uHost.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">가장 낮은 곳</h4>`);
    barList(uHost, { ...o, rows: mk(low) });
  }
  drawU();

  el.insertAdjacentHTML("beforeend", sourcesHtml(data, ["acs_1yr", "acs_5yr"], [
    `도시권·시도 수치는 ${esc(data.vintage)}, 시군구 수치는 ${esc(data.countyVintage)}(5년 합산) 기준이라 값이 빠르게 오르는 시장에서는 더 낮게 나옵니다.`,
    "집값은 실거래가가 아니라 소유자가 스스로 추정한 매도 가격입니다 (ACS).",
    "임대료 ÷ 소득은 서로 다른 가구의 두 중앙값을 비교한 것으로, 대략적인 지표일 뿐 부담을 겪는 임차 가구의 비율이 아닙니다.",
    "빈곤은 전국 공통의 공식 기준선을 쓰며, 지역 생활비를 반영하지 않습니다.",
    ...(data.countiesOffMap ? [`가장 작은 시군구 ${int(data.countiesOffMap)}곳은 헥스 하나보다 작아, 골라도 지도에 윤곽이 그려지지 않습니다.`] : []),
  ]));

  return {
    onMapHover(h) {
      const l = lv();
      const r = h.cell >= 0 ? l.rowAtCell(h.cell) : null;
      scatter.setHot(r ? r.key : null);
      affTable.setHot(r ? r.key : null);
      if (povHist && counties) {
        const c = h.cell >= 0 ? counties.rowAtCell(h.cell) : null;
        povHist.setHot(c ? povHist.binOf(c.v.poverty)?.i ?? null : null);
      }
    },
    onEscape() {
      if (scatter.selected) { clearSel(); return true; }
      return false;
    },
  };
}
