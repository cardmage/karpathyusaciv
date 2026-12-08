// The advisors' data model: three "levels" (states, metros, counties) of rows with typed fields, plus the links
// between rows and the hex map (row → highlight, cell → row). Built once from app.data (counties.json optional).
//
//   level = {id, label, noun, rows: [row], fields: [field], field(key), value(row, key),
//            highlight(rows, opts) → app.state.highlight, rowAtCell(cell) → row | null, focus(row), byKey: Map}
//   row   = {key, name, sub, level, ref, v: {fieldKey: value}}
//   field = {key, label, format, unit, higher_is, source, description, lens?, group, derived?}
import { fin, ratio } from "./util.js";
import { frameBox } from "./frame.js";

const COUNTY_LENS = {
  density: "density", income: "income", home_value: "home", poverty: "poverty", median_age: "age", foreign_born: "foreign_born",
  bachelors: "bachelors", broadband: "broadband", commute: "commute", homeownership: "homeownership", uninsured: "uninsured",
  forest: "forest", developed: "developed",
  // county lenses: Religion Census, CDC PLACES wellbeing (id amenities), FEMA disasters, ACS veterans
  faith: "faith", faith_tradition: "faith_tradition", amenities: "amenities", disasters: "disasters", veterans_pct: "veterans",
};
// County measures we can roll up to states and metros as population-weighted means.
const ROLLUP = ["density", "poverty", "median_age", "foreign_born", "bachelors", "broadband", "commute", "homeownership", "uninsured", "faith", "amenities"];
// Rolled-up means that only approximate the area's true value (a median, a mean of rates or of an index).
const APPROX = new Set(["median_age", "commute", "faith", "amenities"]);
// County counts summed to states and metros, with their share recomputed from the implied denominators
// (count ÷ share = the county's base population), so the area's share is exact, not a mean of county shares.
const SUMS = [["veterans", "veterans_pct"], ["armed_forces", "armed_forces_pct"]];
const LAND_KEYS = ["forest", "crop", "pasture", "grass", "shrub", "wetland", "developed"];
export const LAND_LABEL = {
  forest: "숲", crop: "경작지", pasture: "목초지", grass: "초지", shrub: "관목·황무지", wetland: "습지", developed: "시가지",
};
export const LAND_COLOR = {
  forest: "#3f7a3a", crop: "#d2c457", pasture: "#93b852", grass: "#b9b06a", shrub: "#c9a874", wetland: "#4f9a86", developed: "#9a8f9e",
};
export { LAND_KEYS };

export function buildData(app) {
  const { cities = [], states = [], nation = {}, counties, resources, sources = [] } = app.data;
  const w = app.w;
  const grid = w.grid;
  const owner = w.raw.owner;
  const countyOf = w.raw.county || [];
  const n = grid.size;

  // --- cell indexes ---------------------------------------------------------------------------------------------
  const stateCells = new Map();
  const countyCells = new Map();
  for (let i = 0; i < n; i++) {
    const o = owner[i];
    if (!(o >= 0)) continue;
    if (!stateCells.has(o)) stateCells.set(o, []);
    stateCells.get(o).push(i);
    const c = countyOf[i];
    if (c >= 0) {
      if (!countyCells.has(c)) countyCells.set(c, []);
      countyCells.get(c).push(i);
    }
  }
  // cell → metro: footprints, smaller metros first so a bigger metro's majority wins; then every city's own cell.
  const cellMetro = new Map();
  for (let k = cities.length - 1; k >= 0; k--) for (const cell of cities[k].footprint || []) cellMetro.set(cell, cities[k]);
  for (const c of cities) if (c.cell != null) cellMetro.set(c.cell, c);

  const srcTitle = new Map(sources.map((s) => [s.id, s]));
  const nat = nation.nation || {};
  const vintage = nation.vintage || "ACS 1-year";
  const countyVintage = counties?.vintage || "ACS 5-year";

  // --- fields ---------------------------------------------------------------------------------------------------
  const F = (key, label, format, o = {}) => ({ key, label, format, unit: o.unit || null, higher_is: o.higher_is || "neutral", source: o.source || "", description: o.description || "", lens: o.lens || null, group: o.group || "경제", derived: !!o.derived });
  const econFields = (src) => [
    F("population", "인구", "int", { unit: "명", source: src, group: "사람", description: `거주 인구 (${vintage}, B01003).`, lens: "density" }),
    F("growth", "인구 증감", "signed", { unit: "인구 변화", higher_is: "neutral", source: "pep_population", group: "사람", description: `${(nat.growth_years || []).join("–")} 인구 변화 (인구 추계, 두 해 모두 같은 경계 기준).` }),
    F("gdp", "GDP", "money", { unit: "연간 $", source: "bea_gdp", description: `${nation.gdp_vintage || "BEA"}: 경상 가격 GDP, 일이 이뤄지는 곳 기준.` }),
    F("gdp_pc", "1인당 GDP", "usd", { unit: "주민 1인당 $", higher_is: "good", source: "bea_gdp", description: "GDP ÷ 거주 인구 (GDP 기준 연도 ÷ 인구 기준 연도)." }),
    F("median_income", "소득", "usd", { unit: "가구 소득 중앙값", higher_is: "good", source: src, group: "번영", description: `가구 소득 중앙값 (${vintage}).`, lens: "income" }),
    F("median_rent", "임대료", "usd", { unit: "월 총임대료 중앙값", source: src, group: "번영", description: `월 총임대료 중앙값 (${vintage}).` }),
    F("home_value", "집값", "usd", { unit: "주택 가격 중앙값", source: src, group: "번영", description: `자가 주택 가격 중앙값 (${vintage}).`, lens: "home" }),
    F("affordability", "집값 ÷ 소득", "ratio", { unit: "소득 연수", higher_is: "bad", group: "번영", description: "주택 가격 중앙값 ÷ 가구 소득 중앙값: 보통 집 한 채가 몇 년 치 소득인지 나타냅니다.", derived: true }),
    F("rent_burden", "임대료 ÷ 소득", "pct", { unit: "임대료 중앙값 × 12 ÷ 소득 중앙값", higher_is: "bad", source: src, group: "번영", description: "임대료 중앙값 × 12 ÷ 가구 소득 중앙값 (중앙값끼리의 비율이며, 부담을 느끼는 임차 가구의 비율이 아닙니다)." }),
    F("unemployment", "실업률", "pct", { unit: "실업자 ÷ 경제활동인구", higher_is: "bad", source: src, group: "번영", description: `실업자 ÷ 민간 경제활동인구 (${vintage}, B23025).` }),
    F("employed", "취업자", "int", { unit: "취업한 주민", source: src, description: `취업한 주민, 사는 곳 기준 (${vintage}).` }),
    ...(nation.yields || []).filter((y) => y.unit !== "usd").map((y) => F(`y_${y.key}`, `${y.label} 종사자`, "int", { unit: "종사자", source: src, group: "산출", description: y.description })),
  ];
  const rollupFields = () => counties ? [...ROLLUP.map((k) => {
    const f = counties.fields.find((x) => x.key === k);
    if (!f) return null;
    const approx = APPROX.has(k);
    return F(k, f.label + (approx ? " ≈" : ""), f.format, {
      unit: f.unit, higher_is: f.higher_is, source: f.source || "acs_5yr", group: groupOf(k), lens: COUNTY_LENS[k],
      description: k === "density" ? `거주 인구 ÷ 육지 면적, 소속 시군구 합계 기준 (${countyVintage}).`
        : `${f.description} 시군구 값을 인구 가중 평균으로 합산했습니다${approx ? " (근삿값: 지역 자체의 수치가 아님)" : ""}${f.source === "acs_5yr" || !f.source ? ` (${countyVintage})` : ""}.`,
      derived: true,
    });
  }), ...SUMS.flatMap(([n, p]) => {
    const fn = counties.fields.find((x) => x.key === n), fp = counties.fields.find((x) => x.key === p);
    if (!fn || !fp) return [];
    return [
      F(n, fn.label, fn.format, { unit: fn.unit, source: fn.source, group: groupOf(n), description: `${fn.description} 소속 시군구 합계 (${countyVintage}).`, derived: true }),
      F(p, fp.label, fp.format, { unit: fp.unit, source: fp.source, group: groupOf(p), lens: COUNTY_LENS[p], description: `${fp.description} 소속 시군구 인원 합계 ÷ 기준 인구 합계 (${countyVintage}).`, derived: true }),
    ];
  })].filter(Boolean) : [];

  // --- roll-ups from counties -------------------------------------------------------------------------------------
  const roll = { states: new Map(), metros: new Map() };
  const cRows = [];
  if (counties) {
    const col = Object.fromEntries(counties.columns.map((k, j) => [k, j]));
    counties.rows.forEach((r, i) => cRows.push({ r, i }));
    const add = (map, key, r) => {
      if (key == null) return;
      let a = map.get(key);
      if (!a) map.set(key, (a = { pop: 0, land: 0, s: {}, wt: {}, n: {}, d: {}, dn: {}, dp: {}, zp: {} }));
      const pop = r[col.population];
      if (fin(pop)) a.pop += pop;
      if (fin(r[col.land_km2])) a.land += r[col.land_km2];
      for (const k of ROLLUP) {
        if (k === "density") continue;
        const v = r[col[k]];
        if (fin(v) && fin(pop) && pop > 0) {
          a.s[k] = (a.s[k] || 0) + v * pop;
          a.wt[k] = (a.wt[k] || 0) + pop;
        }
      }
      for (const [n, p] of SUMS) {
        if (col[n] == null) continue;
        const c = r[col[n]], s = col[p] != null ? r[col[p]] : null;
        if (!fin(c)) continue;
        a.n[n] = (a.n[n] || 0) + c;
        // A county with a zero count (share 0) has no implied base: it is estimated from its population at the
        // base-to-population ratio of the other counties (if every county is zero the share stays null, not 0).
        if (fin(s) && s > 0) {
          a.d[n] = (a.d[n] || 0) + c / s;
          a.dn[n] = (a.dn[n] || 0) + c;
          if (fin(pop)) a.dp[n] = (a.dp[n] || 0) + pop;
        } else if (c === 0 && fin(pop)) a.zp[n] = (a.zp[n] || 0) + pop;
      }
    };
    for (const { r } of cRows) {
      add(roll.states, r[col.state], r);
      add(roll.metros, r[col.cbsa], r);
    }
  }
  const rolled = (map, key) => {
    const a = map.get(key);
    const out = {};
    if (!a) return out;
    out.density = a.land > 0 ? a.pop / a.land : null;
    out.land_km2 = a.land || null;
    for (const k of ROLLUP) if (k !== "density") out[k] = a.wt[k] ? a.s[k] / a.wt[k] : null;
    for (const [n, p] of SUMS) {
      out[n] = a.n[n] ?? null;
      const zeroBase = a.zp[n] && a.dp[n] ? (a.zp[n] * a.d[n]) / a.dp[n] : 0;
      out[p] = a.d[n] > 0 ? a.dn[n] / (a.d[n] + zeroBase) : null;
    }
    return out;
  };

  const econValues = (o) => ({
    population: o.population ?? null,
    growth: o.growth ?? null,
    gdp: o.gdp ?? o.yields?.gold ?? null,
    gdp_pc: ratio(o.gdp ?? o.yields?.gold, o.population),
    median_income: o.median_income ?? null,
    median_rent: o.median_rent ?? null,
    home_value: o.home_value ?? null,
    affordability: ratio(o.home_value, o.median_income),
    rent_burden: o.rent_burden ?? null,
    unemployment: o.unemployment ?? null,
    employed: o.employed ?? null,
    ...Object.fromEntries((nation.yields || []).filter((y) => y.unit !== "usd").map((y) => [`y_${y.key}`, o.yields?.[y.key] ?? null])),
  });

  // --- resources by place ---------------------------------------------------------------------------------------
  const items = resources?.items || [];
  const typeById = new Map((resources?.types || []).map((t) => [t.id, t]));
  const mwByMetro = new Map();
  items.forEach((it) => {
    if (typeById.get(it.type)?.unit !== "MW" || !fin(it.value) || !it.cbsa) return;
    mwByMetro.set(it.cbsa, (mwByMetro.get(it.cbsa) || 0) + it.value);
  });

  // --- states ---------------------------------------------------------------------------------------------------
  const stateRows = (Array.isArray(states) ? states : []).map((s, idx) => ({
    key: s.abbr, name: s.name, sub: s.abbr, level: "states", ref: idx,
    v: {
      name: s.name, abbr: s.abbr, ...econValues(s), ...rolled(roll.states, s.abbr),
      ...Object.fromEntries(LAND_KEYS.map((k) => [`land_${k}`, s.land?.[k] ?? null])),
      energy_mw: s.energy ? s.energy.total : null,
    },
  }));
  const landFields = LAND_KEYS.map((k) => F(`land_${k}`, LAND_LABEL[k], "pct", { unit: "토지 비율", source: "nlcd", group: "국토", description: `${LAND_LABEL[k]}이(가) 차지하는 토지 비율 (토지 피복, 지역 헥스 평균).`, lens: k === "forest" ? "forest" : k === "developed" ? "developed" : null }));
  const energyField = F("energy_mw", "지도상 발전 용량", "mw", { unit: "지도에 표시된 발전소 MW", source: "eia_860m", group: "에너지", description: "자원으로 지도에 표시된 발전소의 설비 용량입니다 (유형별 규모 기준 이상만). 전체 발전 설비 용량이 아닙니다." });
  const states_ = makeLevel({
    id: "states", label: "시도", noun: "시도",
    rows: stateRows,
    fields: [F("name", "시도", "text", { group: "이름" }), ...econFields("acs_1yr"), ...rollupFields(), F("land_km2", "육지 면적", "km2", { unit: "km²", source: "census_gazetteer", group: "국토", derived: true }), ...landFields, energyField],
    highlight: (rows) => ({ states: new Set(rows.map((r) => r.ref)) }),
    rowAtCell: (cell, byKey) => (owner[cell] >= 0 ? stateRows[owner[cell]] || null : null),
    focus: (row) => app.selectState(row.ref, { fly: true }),
    cellsOf: (row) => stateCells.get(row.ref) || [],
  });

  // --- metros ---------------------------------------------------------------------------------------------------
  const metroRows = cities.map((c) => ({
    key: c.id, name: c.name, sub: (c.states || []).join("–"), level: "metros", ref: c,
    v: {
      name: c.name, states: (c.states || []).join("–"), kind: c.metro === false ? "소도시권" : "도시권",
      ...econValues(c), ...rolled(roll.metros, c.id), energy_mw: mwByMetro.get(c.id) ?? 0,
    },
  }));
  const metroByCity = new Map(metroRows.map((r) => [r.ref, r]));
  const metros = makeLevel({
    id: "metros", label: "도시권", noun: "도시권",
    rows: metroRows,
    fields: [F("name", "도시권", "text", { group: "이름" }), F("states", "시도", "text", { group: "이름" }), F("kind", "유형", "text", { group: "이름", description: "도시권(도심 인구 5만 명 이상) 또는 소도시권." }), ...econFields("acs_1yr"), ...rollupFields(), F("land_km2", "육지 면적", "km2", { unit: "km²", source: "census_gazetteer", group: "국토", derived: true }), energyField],
    highlight: (rows, o = {}) => {
      const cells = new Set();
      for (const r of rows) for (const c of r.ref.footprint || [r.ref.cell]) cells.add(c);
      return { cells, cities: rows.length <= (o.ringMax ?? 30) ? new Set(rows.map((r) => r.key)) : undefined };
    },
    rowAtCell: (cell) => { const c = cellMetro.get(cell); return c ? metroByCity.get(c) : null; },
    focus: (row) => app.selectCity(row.ref, { fly: true }),
    cellsOf: (row) => row.ref.footprint || [row.ref.cell],
  });

  // --- counties ---------------------------------------------------------------------------------------------------
  let counties_ = null;
  if (counties) {
    const cols = counties.columns;
    const cityName = new Map(cities.map((c) => [c.id, c.name]));
    // counties.json carries the faith_tradition category id; tables and filters read better with its name.
    const tradName = new Map((app.lensById?.get("faith_tradition")?.categories || []).map((c) => [c.id, c.name]));
    const countyRows = cRows.map(({ r, i }) => {
      const v = {};
      cols.forEach((k, j) => (v[k] = r[j]));
      v.metro = v.cbsa ? cityName.get(v.cbsa) || null : null;
      if (v.faith_tradition != null) v.faith_tradition = tradName.get(v.faith_tradition) || v.faith_tradition;
      return { key: v.geoid, name: shortCounty(v.name), full: v.name, sub: v.state, level: "counties", ref: i, v };
    });
    // counties.json rows follow world.json counties; map by geoid anyway in case they ever diverge.
    const worldIdx = new Map((w.raw.counties || []).map((c, k) => [c.geoid, k]));
    for (const row of countyRows) row.ref = worldIdx.get(row.key) ?? row.ref;
    const rowByWorld = new Map(countyRows.map((r) => [r.ref, r]));
    // Counties smaller than a hex own no cell: counties.json `cell` (the hex nearest the county's centre) stands in.
    const cellsOfRow = (r) => countyCells.get(r.ref) || (Number.isInteger(r.v.cell) ? [r.v.cell] : []);
    const fields = counties.fields.filter((f) => f.key !== "cbsa" && f.key !== "geoid" && f.key !== "cell").map((f) => ({
      ...F(f.key, f.key === "name" ? "시군구" : f.label, f.format, { unit: f.unit, higher_is: f.higher_is, source: f.source, description: f.description, lens: COUNTY_LENS[f.key], group: groupOf(f.key) }),
    }));
    fields.splice(2, 0, F("metro", "도시권", "text", { group: "이름", description: "시군구가 속한 도시권 또는 소도시권 (지도에 있는 경우)." }));
    counties_ = makeLevel({
      id: "counties", label: "시군구", noun: "시군구",
      rows: countyRows, fields,
      highlight: (rows) => {
        const cells = new Set();
        for (const r of rows) for (const c of cellsOfRow(r)) cells.add(c);
        return { cells };
      },
      rowAtCell: (cell) => (countyOf[cell] >= 0 ? rowByWorld.get(countyOf[cell]) || null : null),
      focus: (row) => {
        let cells = cellsOfRow(row);
        // A county smaller than a hex owns no cell: frame its metro instead, or open its state.
        if (!cells.length && row.v.cbsa) cells = cities.find((c) => c.id === row.v.cbsa)?.footprint || [];
        if (!cells.length) return app.selectState(row.v.state, { fly: true });
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const c of cells) {
          const x = grid.cx(c), y = grid.cy(c);
          x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        }
        const R = grid.R * 6;
        frameBox(app, { x0: x0 - R, y0: y0 - R, x1: x1 + R, y1: y1 + R }, { pad: 24, maxScale: 2.4 });
      },
      cellsOf: (row) => cellsOfRow(row),
    });
  }

  const countiesOffMap = counties_ ? counties_.rows.filter((r) => !counties_.cellsOf(r).length).length : 0; // no hex, not even a stand-in
  return {
    app, nation, nat, vintage, countyVintage, countiesOffMap,
    levels: { states: states_, metros, counties: counties_ },
    stateCells, countyCells, cellMetro, metroByCity,
    items, typeById,
    source: (id) => srcTitle.get(id) || null,
  };
}

/** "Los Angeles County" → "Los Angeles Co.", "Orleans Parish" → "Orleans Par." (tables and chart labels). */
export function shortCounty(name) {
  return String(name || "").replace(/ County$/, " Co.").replace(/ Parish$/, " Par.");
}

function groupOf(k) {
  if (["population", "density", "median_age", "foreign_born", "growth"].includes(k)) return "사람";
  if (["income", "home_value", "poverty", "homeownership", "uninsured"].includes(k)) return "번영";
  if (["bachelors", "broadband"].includes(k)) return "지식";
  if (["commute"].includes(k)) return "일상";
  if (["forest", "crop", "pasture", "developed", "land_km2"].includes(k)) return "국토";
  if (["name", "state", "metro"].includes(k)) return "이름";
  if (["faith", "faith_tradition"].includes(k)) return "신앙";
  if (["amenities", "mhlth", "loneliness"].includes(k)) return "건강";
  if (["disasters"].includes(k)) return "재해";
  if (["veterans", "veterans_pct", "armed_forces", "armed_forces_pct"].includes(k)) return "군사";
  return "기타";
}

function makeLevel(def) {
  const fieldByKey = new Map(def.fields.map((f) => [f.key, f]));
  const byKey = new Map(def.rows.map((r) => [r.key, r]));
  return {
    ...def,
    byKey,
    field: (k) => fieldByKey.get(k) || null,
    value: (row, k) => row.v[k] ?? null,
    numericFields: () => def.fields.filter((f) => f.format !== "text"),
    /** Add fields after the fact (optional files that load on demand); a key already present is skipped. */
    addFields(list) {
      for (const f of list) {
        if (fieldByKey.has(f.key)) continue;
        def.fields.push(f);
        fieldByKey.set(f.key, f);
      }
    },
  };
}

// --- fields from files that load on demand ------------------------------------------------------------------------
// extendData(data, names) loads the named files (military, districts, citizens) through app.loadData and adds their
// columns to the levels once per data model. Missing files (null) add nothing. Returns the loaded files by name.
const F4 = (key, label, format, o = {}) => ({ key, label, format, unit: o.unit || null, higher_is: o.higher_is || "neutral", source: o.source || "", description: o.description || "", lens: o.lens || null, group: o.group || "기타", derived: !!o.derived });

export async function extendData(data, names) {
  const app = data.app;
  const files = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await app.loadData(n).catch(() => null)])));
  data.extended ??= new Set();
  for (const n of names) {
    if (data.extended.has(n) || !files[n]) continue;
    data.extended.add(n);
    try {
      if (n === "military") extendMilitary(data, files[n]);
      if (n === "districts") extendDistricts(data, files[n]);
      if (n === "citizens") extendCitizens(data, files[n]);
    } catch (err) {
      console.error(`advisors: could not add the ${n} columns`, err);
    }
  }
  return files;
}

function extendMilitary(data, mil) {
  const { states, metros } = data.levels;
  const v = mil.vintage || {};
  const instBy = (k) => {
    const m = new Map();
    for (const it of mil.installations || []) if (it[k]) m.set(it[k], (m.get(it[k]) || 0) + 1);
    return m;
  };
  const byState = instBy("state"), byMetro = instBy("cbsa");
  const src = { personnel: "dmdc_personnel", spending: "oldcc_spending" };
  states.addFields([
    F4("mil_active", "현역 병력", "int", { unit: "명, 근무 시도 기준", source: src.personnel, group: "군사", description: `해안경비대를 포함한 전 군의 현역 인원, 근무 시도 기준 (${v.personnel || "DMDC"}). 해외 파병·임시 근무 인원 대부분은 빠져 있습니다.` }),
    F4("mil_guard_reserve", "방위군·예비군", "int", { unit: "명", source: src.personnel, group: "군사", description: `시도별 방위군·예비군 인원 (${v.personnel || "DMDC"}).` }),
    F4("mil_civilian", "국방부 민간인", "int", { unit: "명", source: src.personnel, group: "군사", description: `국방부 민간인 직원, 근무 시도 기준 (${v.personnel || "DMDC"}).` }),
    F4("def_spending", "국방 지출", "money", { unit: "연간 $", source: src.spending, group: "군사", description: `시도 안의 국방 계약·보조금·급여 (${v.spending || "OLDCC"}). 계약은 기지 위치가 아니라 이행 장소 기준입니다.` }),
    F4("def_per_resident", "주민 1인당 국방비", "usd", { unit: "주민 1인당 $", source: src.spending, group: "군사", description: `국방 지출 ÷ 거주 인구, OLDCC 발표 기준 (${v.spending || "OLDCC"}).` }),
    F4("def_pct_gdp", "GDP 대비 국방비", "pct", { unit: "시도 GDP 대비", source: src.spending, group: "군사", description: `국방 지출 ÷ 시도 GDP, OLDCC 발표 기준 (${v.spending || "OLDCC"}).` }),
    F4("installations", "군 시설", "int", { unit: "MIRTA 시설 수", source: "mirta", group: "군사", description: `시도 안의 운영·준운영·관리 상태 국방 시설 (${v.installations || "MIRTA"}), MIRTA가 분류한 시도 기준. 규모는 비교할 수 없습니다: 사무실일 수도, 훈련장일 수도 있습니다.` }),
  ]);
  for (const r of states.rows) {
    const s = mil.states?.[r.key];
    const p = s?.personnel, sp = s?.spending;
    Object.assign(r.v, {
      mil_active: p?.active?.total ?? null, mil_guard_reserve: p?.guard_reserve?.total ?? null, mil_civilian: p?.civilian?.total ?? null,
      def_spending: sp?.total ?? null, def_per_resident: sp?.per_resident ?? null, def_pct_gdp: sp?.pct_gdp ?? null,
      installations: s ? byState.get(r.key) || 0 : null,
    });
  }
  metros.addFields([
    F4("encampment", "주둔지", "text", { source: "mirta", group: "군사", description: `도시권이 주둔 규칙을 충족하면 요새 또는 주둔지, 아니면 빈칸입니다. ${mil.rules?.encampment || mil.rule || ""}` }),
    F4("installations", "군 시설", "int", { unit: "MIRTA 시설 수", source: "mirta", group: "군사", description: `위치가 도시권 소속 시군구 안에 있는 국방 시설 (MIRTA) (${v.installations || "MIRTA"}). 규모는 비교할 수 없습니다.` }),
  ]);
  for (const r of metros.rows) {
    const c = mil.cities?.[r.key];
    r.v.encampment = c ? (c.tier === "fortress" ? "요새" : "주둔지") + (c.naval ? " (해군)" : "") : null;
    r.v.installations = byMetro.get(r.key) || 0;
  }
}

function extendDistricts(data, d) {
  const { metros, counties } = data.levels;
  const cat = new Map((d.catalog || []).map((c) => [c.id, c]));
  const vint = d.vintage || "BLS QCEW";
  const lb = (x) => (x?.lower_bound ? " (최소)" : "");
  metros.addFields([
    F4("city_type", "도시 유형", "text", { source: "bls_qcew", group: "지구", description: `도시의 배지: 가장 강한 지구의 이름을 따르며, 어떤 특화 분야의 일자리 비율이 전국의 3배 이상이면 그 분야로 부릅니다 (${vint}). 빈칸: 기준을 넘는 지구가 없음 (다변화된 경제).` }),
    F4("districts", "지구", "text", { source: "bls_qcew", group: "지구", description: `도시권이 자격을 갖춘 산업 지구, 강한 순. ${d.rule?.text || ""}` }),
    F4("n_districts", "지구 수", "int", { source: "bls_qcew", group: "지구", description: "기준을 통과한 지구 수 (최대 5개)." }),
    F4("qcew_jobs", "일자리 (QCEW)", "int", { unit: "고용보험 적용 일자리, 사업장 기준", source: "bls_qcew", group: "지구", description: `연평균 고용보험 적용 일자리, 전 소유 형태, 소속 시군구 합계 (${vint}). 사람이 사는 곳 기준인 ACS 수치와 달리 사업장 위치 기준입니다.` }),
    F4("qcew_pay", "평균 급여 (QCEW)", "usd", { unit: "일자리당 연간 $", source: "bls_qcew", group: "지구", description: `적용 일자리당 연평균 급여 (${vint}).` }),
    F4("top_industry", "가장 특화된 산업", "text", { source: "bls_qcew", group: "지구", description: "일자리가 1,000개 이상인 세부 산업(이 프로젝트가 가져오는 산업 중) 가운데 입지 계수가 가장 높은 산업." }),
    F4("top_lq", "그 산업의 입지 계수", "lq", { unit: "× 전국 일자리 비율", source: "bls_qcew", group: "지구", description: "가장 특화된 산업의 입지 계수: 도시권 일자리 중 그 산업 비율 ÷ 전국 일자리 중 그 산업 비율. 일부 시군구 자료가 비공개인 곳에서는 하한값입니다." }),
  ]);
  for (const r of metros.rows) {
    const c = d.cities?.[r.key];
    const top = c?.top?.[0];
    Object.assign(r.v, {
      city_type: c?.badge?.label ?? null,
      districts: c ? (c.districts || []).map((x) => cat.get(x.id)?.name || x.id).join(", ") || null : null,
      n_districts: c ? (c.districts || []).length : null,
      qcew_jobs: c?.emp ?? null, qcew_pay: c?.avg_pay ?? null,
      top_industry: top ? `${d.industries?.[top.naics]?.title || top.naics}${lb(top)}` : null,
      top_lq: top?.lq ?? null,
    });
  }
  if (counties && d.counties) {
    counties.addFields([
      F4("districts", "지구", "text", { source: "bls_qcew", group: "지구", description: `시군구가 자격을 갖춘 산업 지구, 강한 순 (${vint}). ${d.rule?.county_note || ""}` }),
      F4("qcew_jobs", "일자리 (QCEW)", "int", { unit: "고용보험 적용 일자리, 사업장 기준", source: "bls_qcew", group: "지구", description: `연평균 고용보험 적용 일자리, 전 소유 형태 (${vint}).` }),
    ]);
    for (const r of counties.rows) {
      const c = d.counties[r.key];
      r.v.districts = c ? (c.districts || []).map((x) => cat.get(x[0])?.name || x[0]).join(", ") || null : null;
      r.v.qcew_jobs = c?.emp ?? null;
    }
  }
}

// Citizens: a few telling shares of each ACS row (the City View draws the whole mix as person icons).
const CZ = [
  ["workforce", "executive", "경영·관리직"], ["workforce", "engineer", "기술자·과학자"], ["workforce", "healer", "보건 종사자"],
  ["workforce", "service", "서비스 종사자"], ["workforce", "farmer", "농림업 종사자"], ["workforce", "builder", "건설·정비 종사자"],
  ["workforce", "maker", "제조·운송 종사자"],
  ["age", "child", "어린이"], ["age", "young", "청년"], ["age", "elder", "65세 이상 노인"],
  ["commute", "drove_alone", "혼자 운전"], ["commute", "transit", "대중교통"], ["commute", "walk", "걸어서 출근"], ["commute", "home", "재택근무"],
  ["education", "graduate", "대학원 학위"],
  ["nativity", "born_in_state", "같은 시도 출생"], ["nativity", "foreign_born", "해외 출생 (1년)"],
];
function extendCitizens(data, cz) {
  const { metros } = data.levels;
  const vint = cz.vintage || "ACS 1-year";
  const label = new Map(Object.entries(cz.groups || {}).flatMap(([row, list]) => list.map((g) => [`${row}.${g.key}`, g.label])));
  const rowDesc = cz.rows || {};
  const grp = { workforce: "시민: 직업", age: "시민: 연령", commute: "시민: 통근", education: "시민: 교육", nativity: "시민: 출신" };
  metros.addFields([
    ...CZ.map(([row, key, lbl]) => F4(`cz_${key}`, lbl, "pct", {
      unit: `${(rowDesc[row] || row).toLowerCase()} 중 비율`, source: "acs_1yr", group: grp[row],
      description: `${label.get(`${row}.${key}`) || lbl}: ${(rowDesc[row] || row).toLowerCase()} 중 비율 (${vint}). 통계표에서 빠진 지역은 빈칸입니다.${row === "commute" ? " 전체 주민이 아니라 통근자 중 비율입니다." : ""}`,
    })),
    F4("cz_median_age", "나이 중앙값 (1년)", "years", { unit: "세", source: "acs_1yr", group: grp.age, description: `주민 나이 중앙값, ACS B01002 (${vint}): 시군구 합산값과 달리 지역 자체의 중앙값입니다.` }),
    F4("cz_degree", "학사 이상 (1년)", "pct", { unit: "25세 이상 성인 중", source: "acs_1yr", group: grp.education, description: `학사 이상 학위를 가진 25세 이상 성인 (${vint}, C15003).` }),
    F4("cz_specialist", "가장 두드러진 시민", "text", { source: "acs_1yr", group: "시민", description: `전국 비율보다 가장 많이 두드러진 범주 (최소 1.5배). ${cz.rule?.text || ""}` }),
  ]);
  for (const r of metros.rows) {
    const c = cz.cities?.[r.key];
    for (const [row, key] of CZ) r.v[`cz_${key}`] = c?.[row]?.shares?.[key] ?? null;
    r.v.cz_median_age = c?.age?.median ?? null;
    r.v.cz_degree = c?.education?.bachelors_plus ?? null;
    const sp = (c?.specialists || []).find((s) => s.ratio >= 1);
    r.v.cz_specialist = sp ? `${label.get(`${sp.row}.${sp.key}`) || sp.key} ×${sp.ratio.toFixed(1)}${c.reliable === false ? " (소도시권: 대략값)" : ""}` : null;
  }
}

/** The highlight for a set of rows of one level, with defaults (gold outline, other land dimmed when asked). */
export function rowsHighlight(level, rows, opts = {}) {
  if (!level || !rows || !rows.length) return null;
  const one = rows.length === 1 ? rows[0] : null;
  const label = opts.label ?? (one ? (one.level === "states" ? one.name : `${one.full || one.name}${one.sub ? `, ${one.sub}` : ""}`) : "");
  return { ...level.highlight(rows, opts), dimOthers: !!opts.dim, color: opts.color, label };
}
