// City View "Districts": the metro's real industry specialisation (districts.json, BLS QCEW) as strategy-game
// districts, plus the Encampment tier from military.json (installations + armed-forces residents).
//
//   cityDistricts(ddata, mil, id) → [district]   the metro's districts, strongest first, each with what the dock and
//                                                the map plaques need ({id, name, short, color, icon, lq, emp, …})
//   badgeOf(ddata, id) → {label, text, color, icon, district} | null | undefined   the city-type badge
//   districtsHtml(m, ddata, mil) → HTML          the section body
//   badgeHtml(m, ddata) → HTML                   the header badge
import { esc, int, pct } from "../../format.js";
import { compact, money } from "./fmt.js";
import { icon } from "../../ui/icon.js";
import { hasIcon } from "../../icons.js";

// Icons the district catalog names (d-*) are not drawn yet; until they are, a near icon from the set stands in,
// and canvas plaques without any icon get the letter in `mark`.
const FALLBACK = {
  campus: ["y-science", "🎓"], commercial_hub: ["i-finance", "💰"], industrial_zone: ["i-manufacturing", "🏭"],
  harbor: ["i-transportation", "⚓"], theater_square: ["i-arts", "🎭"], entertainment_complex: ["i-accommodation", "🎡"],
  aerodrome: ["i-transportation", "✈️"], government_plaza: ["i-public_admin", "🏛"], encampment: [null, "⛺"],
  aqueduct: ["i-utilities", "💧"],
};
const SHORT = {
  campus: "캠퍼스", commercial_hub: "상업", industrial_zone: "산업", harbor: "항만", theater_square: "극장가",
  entertainment_complex: "유흥", aerodrome: "비행장", government_plaza: "정부 청사", encampment: "주둔지",
  aqueduct: "송수로",
};
const TIER = { garrison: "수비대", fortress: "요새" };

const catCache = new WeakMap();
function catalog(ddata) {
  let m = catCache.get(ddata);
  if (!m) catCache.set(ddata, (m = new Map((ddata?.catalog || []).map((c) => [c.id, c]))));
  return m;
}

export function iconFor(id, cat) {
  if (cat?.icon && hasIcon(cat.icon)) return cat.icon;
  const f = FALLBACK[id]?.[0];
  return f && hasIcon(f) ? f : null;
}

const instCache = new WeakMap();
function installationsById(mil) {
  let m = instCache.get(mil);
  if (!m) instCache.set(mil, (m = new Map((mil?.installations || []).map((i) => [i.id, i]))));
  return m;
}

/**
 * The metro's districts: districts.json entries (strongest first), with military.json's Encampment merged in (its
 * tier label; added at the end when only military.json has one).
 */
export function cityDistricts(ddata, mil, id) {
  const cat = catalog(ddata);
  const row = ddata?.cities?.[id] || null;
  const mc = mil?.cities?.[id] || null;
  const out = [];
  for (const d of row?.districts || []) {
    const c = cat.get(d.id) || {};
    const spec = d.via === "specialty" && d.sub;
    out.push({
      ...d, name: c.name || d.id, color: c.color || "#5a6a7a", icon: iconFor(d.id, c), emoji: FALLBACK[d.id]?.[1] || "◆",
      cat: c, subName: d.sub ? c.sub?.[d.sub] || ddata.industries?.[d.sub]?.title || d.sub : null,
      // The map plaque: a speciality-qualified district is labelled by that speciality (its own LQ is the reason).
      short: spec ? c.sub?.[d.sub] || SHORT[d.id] : SHORT[d.id] || c.name || d.id,
      mapLq: spec ? d.sub_lq : d.lq,
      military: d.id === "encampment" ? mc : null,
    });
  }
  if (mc && !out.some((d) => d.id === "encampment")) {
    const c = cat.get("encampment") || {};
    out.push({
      id: "encampment", name: c.name || "주둔지", color: c.color || "#8a4a3a", icon: iconFor("encampment", c), emoji: "⛺",
      cat: c, lq: null, emp: null, short: TIER[mc.tier] || "주둔지", mapLq: null, military: mc, militaryOnly: true,
    });
  }
  for (const d of out) {
    if (d.military) d.tierLabel = TIER[d.military.tier] || d.military.tier;
  }
  return out;
}

/** The city-type badge; undefined while districts.json is loading, null when there is none. */
export function badgeOf(ddata, id) {
  if (!ddata) return ddata; // undefined (loading) or null (missing)
  const row = ddata.cities?.[id];
  if (!row) return null;
  if (!row.badge) return { label: "다각화형", text: "기준을 넘는 지구가 없습니다. 두드러진 산업군이 없습니다.", color: "#6a7484", icon: null, district: null };
  const c = catalog(ddata).get(row.badge.district) || {};
  return { ...row.badge, color: c.color || "#6a7484", icon: iconFor(row.badge.district, c), emoji: FALLBACK[row.badge.district]?.[1] };
}

export function badgeHtml(m, ddata) {
  const b = badgeOf(ddata, m.city.id);
  if (!b) return "";
  return `<span class="cv-type${b.district ? "" : " plain"}" style="--tc:${esc(b.color)}" title="도시 유형: ${esc(b.text || b.label)}${ddata.year ? ` (${esc(String(ddata.year))})` : ""}">
    <span class="cv-type-ic">${icon(b.icon, b.emoji || "◆", { size: 13 })}</span>${esc(b.label)}</span>`;
}

const ge = (lb) => (lb ? "≥" : "");
const signed = (x) => (x == null ? "–" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(1)}%`);

function lqTag(lq, lb, tip) {
  if (lq == null) return "";
  const cls = lq >= 1.25 ? "hi" : lq <= 0.75 ? "lo" : "mid";
  return `<span class="cv-lq ${cls}" title="${esc(tip || `입지계수: 전국 일자리 비중의 ${lq.toFixed(2)}배`)}">×${ge(lb)}${lq.toFixed(1)}</span>`;
}

function districtCard(d, row, ddata, mil) {
  const nat = ddata?.national || {};
  const c = d.cat || {};
  const lb = !!d.lower_bound;
  const supTip = lb ? ` 소속 시군구 ${d.suppressed}곳에서 일부 수치가 공개되지 않아 하한값입니다.` : "";
  const facts = [];
  if (d.emp != null) {
    facts.push(`<div><span>일자리</span><b>${ge(lb)}${compact(d.emp)}</b><small>${d.share != null ? `도시권의 ${pct(d.share, 1)}` : ""}</small></div>`);
  }
  if (d.avg_pay != null) {
    facts.push(`<div><span>평균 급여</span><b>${money(d.avg_pay)}</b><small>${row?.avg_pay != null ? `도시권 ${money(row.avg_pay)}` : ""}</small></div>`);
  }
  if (d.strength != null) {
    facts.push(`<div title="전국 평균을 넘는 일자리: 일자리 − 일자리 ÷ 입지계수 (지구 순위 기준)"><span>평균 초과</span><b>${ge(lb)}${compact(Math.max(0, d.strength))}</b><small>일자리</small></div>`);
  }
  let spec = "";
  if (d.sub && d.subName) {
    // the speciality's own withheld flag (districts.json sub_lower_bound; older files: the top-industries row)
    const slb = d.sub_lower_bound ?? !!(row?.top || []).find((t) => t.naics === d.sub)?.lower_bound;
    spec = `<p class="cv-dc-sub">${d.via === "specialty" ? "자격 근거" : "가장 강한 특화 분야"}: <b>${esc(d.subName)}</b> ${lqTag(d.sub_lq, slb, slb ? `입지계수: 전국 비중의 최소 ${d.sub_lq.toFixed(2)}배 (일부 수치가 공개되지 않아 하한값입니다)` : undefined)}${
      d.sub_emp != null ? ` <small>일자리 ${ge(slb)}${compact(d.sub_emp)}</small>` : ""}${
      d.via === "specialty" && d.lq != null ? `<br><small>이 지구의 산업 전체는 전국 비중의 ${d.lq.toFixed(2)}배이며, 이 특화 분야만으로 기준을 넘습니다.</small>` : ""}</p>`;
  }
  let milHtml = "";
  if (d.military) {
    const mc = d.military;
    const inst = installationsById(mil);
    const names = (mc.installations || []).map((i) => inst.get(i)?.name).filter(Boolean);
    milHtml = `<div class="cv-dc-mil">
      <p><b>${esc(d.tierLabel)}</b>${mc.naval ? " (해군)" : ""}: 군인 주민 ${int(mc.armed_forces)}명, 16세 이상 인구의 ${pct(mc.share, mc.share < 0.01 ? 2 : 1)}.</p>
      ${names.length ? `<p class="cv-dc-inst">${names.slice(0, 5).map((n) => `<span>${esc(n)}</span>`).join("")}${
        mc.installation_count > Math.min(5, names.length) ? `<small>외 ${mc.installation_count - Math.min(5, names.length)}곳</small>` : ""}</p>` : ""}
    </div>`;
  }
  const caveat = c.caveat ? `<p class="cv-dc-cav">${esc(c.caveat)}</p>` : "";
  const title = d.militaryOnly ? `${esc(d.name)} · ${esc(d.tierLabel)}` : d.military ? `${esc(d.name)} · ${esc(d.tierLabel)}` : esc(d.name);
  return `<div class="cv-dc" style="--dc:${esc(d.color)}" title="${esc(c.description || "")}${esc(supTip)}">
    <div class="cv-dc-h"><span class="cv-dc-hex">${icon(d.icon, d.emoji, { size: 18 })}</span>
      <div class="cv-dc-t"><b>${title}</b><small>${esc(c.description || "")}</small></div>
      ${d.lq != null ? lqTag(d.lq, lb, `입지계수: 이 산업들의 도시권 일자리 비중은 전국 비중의 ${d.lq.toFixed(2)}배입니다.${supTip}`) : ""}</div>
    ${facts.length ? `<div class="cv-dc-f">${facts.join("")}</div>` : ""}
    ${spec}${milHtml}${caveat}
  </div>`;
}

function topTable(row, ddata) {
  const top = row?.top || [];
  if (!top.length) return "";
  const max = Math.max(...top.map((t) => t.lq || 0), 1);
  return `<h4 class="cv-h4">가장 특화된 산업 <span class="muted">입지계수 순</span></h4>
  <div class="cv-top" role="table" aria-label="가장 특화된 산업">
    <div class="cv-top-r cv-top-hd" role="row"><span role="columnheader">산업</span><span role="columnheader">일자리</span><span role="columnheader">×전국</span><span role="columnheader">급여</span><span role="columnheader">1년</span></div>
    ${top.map((t) => {
      const title = ddata.industries?.[t.naics]?.title || `산업 코드 ${t.naics}`;
      const lb = !!t.lower_bound;
      return `<div class="cv-top-r" role="row" title="${esc(title)} (산업 코드 ${esc(t.naics)})${lb ? `. 하한값: 소속 시군구 ${t.suppressed}곳에서 공개되지 않았습니다.` : ""}">
        <span role="cell" class="cv-top-n">${esc(title)}<i style="width:${((Math.log(1 + (t.lq || 0)) / Math.log(1 + max)) * 100).toFixed(1)}%"></i></span>
        <span role="cell">${ge(lb)}${compact(t.emp)}</span>
        <span role="cell"><b>${t.lq != null ? `${ge(lb)}${t.lq.toFixed(1)}` : "–"}</b></span>
        <span role="cell">${money(t.avg_pay)}</span>
        <span role="cell" class="${t.oty_pct == null ? "" : t.oty_pct >= 0 ? "good" : "bad"}">${signed(t.oty_pct)}</span></div>`;
    }).join("")}
  </div>`;
}

/** The Districts section body. ddata: districts.json (undefined while loading, null when missing). */
export function districtsHtml(m, ddata, mil) {
  if (ddata === undefined) return `<p class="muted cv-note">지구 불러오는 중…</p>`;
  if (!ddata) return `<p class="muted cv-note">지구 자료가 없습니다.</p>`;
  const id = m.city.id;
  const row = ddata.cities?.[id] || null;
  const list = cityDistricts(ddata, mil, id);
  const b = badgeOf(ddata, id);
  let lead;
  if (!row) {
    lead = `<p class="cv-lead">${esc(m.city.name)}의 소속 시군구에는 공표된 일자리 통계가 없어 산업 지구가 없습니다.</p>`;
  } else {
    const cnt = row.counties ? ` (소속 시군구 ${row.counties[1]}곳 중 ${row.counties[0]}곳)` : "";
    lead = `<p class="cv-lead">${b?.district ? `<b class="cv-type-l" style="--tc:${esc(b.color)}">${esc(b.label)}</b> · ${esc(b.text || "")}. ` : ""}${
      int(row.emp)}개 일자리 집계${esc(cnt)}, 평균 급여 ${money(row.avg_pay)} (전국 ${money(ddata.national?.avg_pay)}).</p>`;
  }
  const cards = list.length
    ? `<div class="cv-dcs">${list.map((d) => districtCard(d, row, ddata, mil)).join("")}</div>`
    : row ? `<p class="muted cv-note">이곳에는 기준을 넘는 지구가 없습니다. 도시권의 일자리 분포가 전국과 비슷합니다.</p>` : "";
  const milRule = mil?.rule && list.some((d) => d.military) ? `<p><b>주둔지 등급</b>: ${esc(mil.rule)}</p>` : "";
  return `${lead}
    ${cards}
    ${topTable(row, ddata)}
    <div class="cv-schematic">
      <p><b>◆ 지도에서</b> 각 지구는 도시 근처의 도시권 헥스에 패로 표시됩니다. 위치는 모식적입니다. 도시권이 무엇에 특화했는지를 보여 줄 뿐, 실제 일자리가 있는 곳은 아닙니다.</p>
    </div>
    <details class="cv-more cv-rule"><summary>지구 선정 방법</summary>
      <p>${esc(ddata.rule?.text || "")}</p>${milRule}
      <p>일자리는 종사자의 거주지가 아니라 사업체 소재지 기준으로 셉니다. 자영업자, 대부분의 농업 종사자, 철도, 현역 군인은 빠집니다.</p>
    </details>
    <p class="cv-note">${esc(ddata.vintage || "사업체 일자리 통계")}, 모든 소유 형태 (정부 청사와 주둔지는 중앙·광역 정부만). ×N = 입지계수, ≥ = 하한값 (일부 시군구 수치 비공개).${
      mil && list.some((d) => d.military) ? ` 주둔지 등급: ${esc(typeof mil.vintage === "object" ? [mil.vintage.installations, mil.vintage.acs].filter(Boolean).join("; ") : mil.vintage || "")}.` : ""}</p>`;
}
