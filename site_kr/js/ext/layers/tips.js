// Hover tooltips for the map-art layers (HTML strings; every data value is escaped). Each says where the number comes
// from and the caveat that matters for it (FAF values are model estimates; bases have no published headcount; the
// trade arc is a drawing aid; curated landmarks are an editorial pick).
import { esc, compact, int, pct } from "../../format.js";
import { FORT_KINDS, fortKind, WONDER_KINDS } from "../../render/art/sites.js";
import { MODE_STYLE } from "../../render/art/improvements.js";

const muted = (s) => `<span class="muted">${s}</span>`;
const num = (n, d = 1) => (n == null || !Number.isFinite(n) ? "–" : compact(n));
const sign = (x) => (x > 0 ? "+" : x < 0 ? "−" : "±");

function usd(n) {
  if (n == null || !Number.isFinite(n)) return "–";
  const a = Math.abs(n);
  if (a >= 1e12) return `${(n / 1e12).toFixed(2)}조 원`;
  if (a >= 1e8) return `${(n / 1e8).toFixed(a >= 1e10 ? 0 : 1)}억 원`;
  if (a >= 1e4) return `${int(n / 1e4)}만 원`;
  return `${int(n)}원`;
}

const HUB_NAME = { L: "대형 허브 공항", M: "중형 허브 공항", S: "소형 허브 공항", N: "비허브 주요 공항" };
const PORT_TYPE = { coastal: "연안 항만", great_lakes: "호수 항만", inland: "내륙 하천 항만" };

export const tips = {
  port(p, m) {
    const yr = p.year ?? "";
    const lines = [
      `<b>${esc(p.name)}</b> ${muted(`${esc(PORT_TYPE[p.type] || "항만")}, ${esc(p.state || "")}`)}`,
      `물동량 #${esc(p.rank)} · <b>${num(p.tons)}</b> 쇼트톤 (${esc(yr)})`,
    ];
    if (p.foreign != null || p.domestic != null) lines.push(`국제 ${num(p.foreign)} · 국내 ${num(p.domestic)}`);
    if (p.imports != null || p.exports != null) lines.push(`수입 ${num(p.imports)} · 수출 ${num(p.exports)}`);
    lines.push(muted("주요 항만 통계. 항만 구역의 중심에 표시합니다 (긴 하천 항만은 대략적인 위치)."));
    return lines.join("<br>");
  },
  airport(a) {
    const lines = [`<b>${esc(a.id)} · ${esc(a.name)}</b> ${muted(esc([a.city, a.state].filter(Boolean).join(", ")))}`];
    lines.push(a.hub ? esc(HUB_NAME[a.hub] || a.hub) : "화물 전용 공항 (주요 여객 공항 아님)");
    if (a.enplanements != null) {
      let ch = "";
      if (a.enplanements_prev > 0) {
        const r = a.enplanements / a.enplanements_prev - 1;
        ch = ` (${a.year - 1}년 대비 ${sign(r)}${Math.abs(r * 100).toFixed(1)}%)`;
      }
      lines.push(`${esc(a.year)}년 탑승객 <b>${num(a.enplanements)}</b>명${ch}`);
    }
    if (a.cargo_lbs != null) lines.push(`화물기 착륙 중량 ${num(a.cargo_lbs)} lb`);
    lines.push(muted("연간 탑승객 및 화물 통계."));
    return lines.join("<br>");
  },
  fort(f, m) {
    const comp = m.data.military?.components?.find((c) => c.id === f.component);
    const name = comp?.name || FORT_KINDS[fortKind(f.component)]?.name || "국방 시설";
    const tier = { major: "주요 기지", base: "기지", site: "시설" }[f.tier] || "";
    const status = { act: "", semi: " · 부분 가동", care: " · 관리 상태" }[f.status] ?? "";
    const lines = [
      `<b>${esc(f.name)}</b> ${muted(esc(f.state || ""))}`,
      `${esc(name)}${f.joint ? " · 합동 기지" : ""} · ${esc(tier)}${esc(status)}`,
    ];
    if (f.area_km2 != null) lines.push(`경계 면적 ${int(f.area_km2)} km²`);
    lines.push(muted("군 시설 경계 자료. 기지별 인원이 공표되지 않아 경계 면적으로 크기를 정합니다."));
    return lines.join("<br>");
  },
  range(r, m) {
    const comp = m.data.military?.components?.find((c) => c.id === r.component);
    return [
      `<b>${esc(r.name)}</b> ${muted(esc(r.state || ""))}`,
      `제한 구역 · ${esc(comp?.name || "")} · ${int(r.area_km2)} km²`,
      muted("가장 큰 군 시설 경계 30곳 중 하나로, 걸쳐 있는 헥스에 그립니다."),
    ].join("<br>");
  },
  wonder(x, m) {
    const k = WONDER_KINDS[x.kind]?.name || "불가사의";
    const rule = m.data.wonders?.rules?.find((r) => r.id === x.rule);
    const mt = x.metrics || {};
    const lines = [`<b>${esc(x.name)}</b> ${muted(esc([x.state].filter(Boolean).join("")))}`];
    if (x.kind === "university") {
      lines.push(`${esc(k)} · 연구비 #${esc(x.rank)}`);
      if (mt.rd_usd != null) lines.push(`연구개발비 ${usd(mt.rd_usd)} (${esc(mt.year)} 회계연도)${mt.federal_usd != null ? `, 중앙정부 ${pct(mt.federal_usd / mt.rd_usd, 0)}` : ""}`);
      if (mt.enrollment != null) lines.push(`학생 ${int(mt.enrollment)}명 (12개월 등록 인원, ${esc(mt.enrollment_year)})`);
    } else if (x.curated) {
      lines.push(`${esc(k)} · 엄선 (데이터 순위가 아닌 편집 선정)`);
      if (mt.visits != null) lines.push(`방문객 ${num(mt.visits)}명 (${esc(mt.year)})`);
      if (mt.designated) lines.push(`${esc(mt.designated)}년 국가 사적 지정`);
    } else {
      lines.push(`${esc(k)} · 방문객 #${esc(x.rank)}${mt.unit_type ? ` (${esc(mt.unit_type === "National Park" ? "국립공원" : "기타 공원")} 중)` : ""}`);
      if (mt.visits != null) lines.push(`방문객 <b>${num(mt.visits)}</b>명 (${esc(mt.year)})${mt.visits_of ? ` ${muted(`(${esc(mt.visits_of)})`)}` : ""}`);
      if (mt.area_km2 != null) lines.push(`${int(mt.area_km2)} km²`);
    }
    if (rule?.text) lines.push(muted(esc(rule.text)));
    return lines.join("<br>");
  },
  route(rt, m) {
    const r = rt.route;
    const t = m.data.trade || {};
    const a = rt.a?.short || rt.a?.name || r.a, b = rt.b?.short || rt.b?.name || r.b;
    const modes = Object.entries(r.modes || {}).filter(([, v]) => v >= 0.05).sort((p, q) => q[1] - p[1])
      .map(([k, v]) => `${esc(MODE_STYLE[k]?.label || k)} ${Math.round(v * 100)}%`).join(" · ");
    const com = t.commodities?.[r.top_commodity];
    const lines = [
      `<b>${esc(a)} ⇄ ${esc(b)}</b> ${muted(`교역로 #${esc(r.rank)}`)}`,
      `연간 화물 <b>${usd(r.value_musd * 1e6)}</b>, ${num(r.tons_k * 1e3)} 쇼트톤 (${esc(t.year ?? "")} 추정치)`,
    ];
    if (modes) lines.push(modes);
    if (com) lines.push(`주요 품목: ${esc(com)}`);
    lines.push(muted("양방향 합계. 각 지역의 최대 도시 사이에 호로 그립니다. 자료는 화물의 출발지와 도착지만 기록하며 실제 경로는 아닙니다."));
    return lines.join("<br>");
  },
};
