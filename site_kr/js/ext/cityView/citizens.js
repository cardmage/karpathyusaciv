// City View "Citizens" rows: the metro's people as rows of small figures (citizens.json, ACS 1-year).
//
//   citizensHtml(m, data) → HTML      the rows (placeholders for the figure canvases)
//   mountCitizens(host, m, data)       paints the figures and wires the hover / focus read-out
//
// Each row: N figures (workforce 20, ages 10, commute 10 from the file; education and origins 10, rounded here with
// the same largest-remainder method), a caption ("each figure ≈ 72K workers"), a read-out line that a hovered or
// focused figure fills ("1 in 7 workers in San Jose is an engineer, coder or scientist (US: 1 in 14)"), and a thin
// U.S. bar for comparison. A row Census left out is said so, never drawn as zeros.
import { esc, int, pct } from "../../format.js";
import { compact } from "./fmt.js";
import { CATEGORY_COLOR, figureCanvas, loadPainter } from "./figures.js";

const ROWS = [
  { id: "workforce", title: "노동력", sub: "직업별", noun: ["종사자", "종사자"], n: null },
  { id: "age", title: "세대", sub: "연령별", noun: ["주민", "주민"], n: null },
  { id: "commute", title: "통근", sub: "출근 방법", noun: ["종사자", "종사자"], n: null },
  { id: "education", title: "학력", sub: "25세 이상 성인", noun: ["성인", "25세 이상 성인"], n: 10 },
  { id: "nativity", title: "출신지", sub: "주민의 출생지", noun: ["주민", "주민"], n: 10 },
];

// [singular verb phrase, plural verb phrase] per category, for "1 in 7 workers in X is …" / "7 in 10 … are …".
const PHRASE = {
  workforce: {
    executive: ["임원이나 관리자입니다", "임원이나 관리자입니다"],
    engineer: ["엔지니어, 개발자 또는 과학자입니다", "엔지니어, 개발자 또는 과학자입니다"],
    scholar: ["교사, 법률가, 예술가 또는 언론인입니다", "교사, 법률가, 예술가 또는 언론인입니다"],
    healer: ["보건의료 분야에서 일합니다", "보건의료 분야에서 일합니다"],
    service: ["음식, 청소, 돌봄 또는 보안 서비스직에서 일합니다", "음식, 청소, 돌봄 또는 보안 서비스직에서 일합니다"],
    clerk: ["판매직이나 사무직에서 일합니다", "판매직이나 사무직에서 일합니다"],
    farmer: ["농업, 어업 또는 임업에 종사합니다", "농업, 어업 또는 임업에 종사합니다"],
    builder: ["건설, 설치 또는 수리 일을 합니다", "건설, 설치 또는 수리 일을 합니다"],
    maker: ["공장, 운송 또는 창고에서 일합니다", "공장, 운송 또는 창고에서 일합니다"],
  },
  age: {
    child: ["어린이(18세 미만)입니다", "어린이(18세 미만)입니다"],
    young: ["청년(18–34세)입니다", "청년(18–34세)입니다"],
    midlife: ["중년(35–64세)입니다", "중년(35–64세)입니다"],
    elder: ["65세 이상입니다", "65세 이상입니다"],
  },
  commute: {
    drove_alone: ["혼자 차를 몰고 출근합니다", "혼자 차를 몰고 출근합니다"],
    carpool: ["카풀로 출근합니다", "카풀로 출근합니다"],
    transit: ["대중교통으로 출근합니다", "대중교통으로 출근합니다"],
    walk: ["걸어서 출근합니다", "걸어서 출근합니다"],
    other: ["자전거, 택시, 오토바이 등 다른 수단으로 출근합니다", "자전거, 택시, 오토바이 등 다른 수단으로 출근합니다"],
    home: ["재택근무를 합니다", "재택근무를 합니다"],
  },
  education: {
    less_than_hs: ["고등학교 졸업장이 없습니다", "고등학교 졸업장이 없습니다"],
    high_school: ["고등학교(또는 검정고시)를 마쳤지만 대학은 다니지 않았습니다", "고등학교(또는 검정고시)를 마쳤지만 대학은 다니지 않았습니다"],
    some_college: ["대학을 다니다 그만두었거나 전문학사 학위가 있습니다", "대학을 다니다 그만두었거나 전문학사 학위가 있습니다"],
    bachelors: ["학사 학위가 최종 학력입니다", "학사 학위가 최종 학력입니다"],
    graduate: ["석사, 전문 학위 또는 박사 학위가 있습니다", "석사, 전문 학위 또는 박사 학위가 있습니다"],
  },
  nativity: {
    born_in_state: ["지금 사는 시도에서 태어났습니다", "지금 사는 시도에서 태어났습니다"],
    other_state: ["다른 시도에서 태어났습니다", "다른 시도에서 태어났습니다"],
    native_abroad: ["국외에서 내국인으로 태어났습니다", "국외에서 내국인으로 태어났습니다"],
    foreign_born: ["다른 나라에서 태어났습니다", "다른 나라에서 태어났습니다"],
  },
};

// Short legend labels (the file's labels are long).
const SHORT = {
  workforce: { executive: "관리자", engineer: "엔지니어", scholar: "교육·예술", healer: "보건", service: "서비스",
    clerk: "판매·사무", farmer: "농림어업", builder: "건설", maker: "생산·운송" },
  age: { child: "18세 미만", young: "18–34세", midlife: "35–64세", elder: "65세 이상" },
  commute: { drove_alone: "혼자 운전", carpool: "카풀", transit: "대중교통", walk: "도보", other: "자전거·기타", home: "재택" },
  education: { less_than_hs: "고졸 미만", high_school: "고졸", some_college: "대학 중퇴·전문학사", bachelors: "학사", graduate: "대학원" },
  nativity: { born_in_state: "같은 시도", other_state: "다른 시도", native_abroad: "국외 출생 내국인", foreign_born: "다른 나라" },
};

/** Largest-remainder rounding of counts into n figures (the pipeline's method, for rows without figures). */
export function largestRemainder(counts, keys, n) {
  const tot = keys.reduce((a, k) => a + (counts[k] || 0), 0);
  if (!(tot > 0)) return null;
  const raw = keys.map((k) => ((counts[k] || 0) / tot) * n);
  const out = raw.map(Math.floor);
  let left = n - out.reduce((a, v) => a + v, 0);
  const order = raw.map((v, j) => [v - Math.floor(v), j]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; k < left; k++) out[order[k][1]]++;
  return Object.fromEntries(keys.map((k, j) => [k, out[j]]));
}

/** "1 in 7", "3 in 10", "fewer than 1 in 1,000". */
export function oneIn(share) {
  if (share == null || !Number.isFinite(share)) return null;
  if (share <= 0) return { text: "없음", plural: true };
  if (share < 0.001) return { text: "1,000명 중 1명 미만", plural: false };
  if (share >= 0.3) {
    const k = Math.round(share * 10);
    return k >= 10 ? { text: "거의 모두", plural: true } : { text: `10명 중 ${k}명`, plural: k !== 1 };
  }
  const n = Math.round(1 / share);
  return { text: `${int(n)}명 중 1명`, plural: false };
}

function sentence(rowId, key, share, natShare, cityName, noun) {
  const a = oneIn(share);
  if (!a) return "";
  const ph = PHRASE[rowId]?.[key] || ["이 그룹에 속합니다", "이 그룹에 속합니다"];
  const us = oneIn(natShare);
  const usTxt = us ? ` (전국: ${us.text})` : "";
  if (share <= 0) return `${cityName} ${noun[1]} 중 해당자가 없습니다${usTxt}`;
  const last = a.text.charCodeAt(a.text.length - 1) - 0xac00;
  const josa = last >= 0 && last < 11172 && last % 28 === 0 ? "가" : "이";
  return `${cityName} ${noun[1]} ${a.text}${josa} ${a.plural ? ph[1] : ph[0]}${usTxt}`;
}

function rowModel(rowDef, row, nat, groups, figuresN) {
  const keys = (groups[rowDef.id] || []).map((g) => g.key);
  const n = figuresN[rowDef.id] ?? rowDef.n ?? 10;
  const figs = row.figures || largestRemainder(row.counts || {}, keys, n);
  const natFigs = nat?.figures || (nat ? largestRemainder(nat.counts || {}, keys, n) : null);
  return { keys, n, figs, natFigs };
}

// Specialists by row/key from the file (ratios from unrounded shares).
function specMap(city) {
  const m = new Map();
  for (const s of city?.specialists || []) m.set(`${s.row}|${s.key}`, s);
  return m;
}

/** The Citizens rows. data = citizens.json (or null / undefined while loading). */
export function citizensHtml(m, data) {
  const c = m.city;
  if (data === undefined) return `<p class="muted cv-note">시민 구성 불러오는 중…</p>`;
  if (!data || !data.cities) return `<p class="muted cv-note">시민 구성 자료가 없습니다.</p>`;
  const row0 = data.cities[c.id];
  if (!row0) {
    return `<p class="muted cv-note">${esc(data.vintage || "표본 조사")}에는 ${esc(c.name)}의 시민 통계가 공표되지 않아(작은 지역은 빠집니다) 시민 구성을 보여 줄 수 없습니다.</p>`;
  }
  const nat = data.national || {};
  const groups = data.groups || {};
  const specs = specMap(row0);
  const label = Object.fromEntries(Object.entries(groups).map(([r, gs]) => [r, Object.fromEntries(gs.map((g) => [g.key, g.label]))]));

  // Headline: median age, degrees, foreign-born, and the "great person" call-out (the strongest specialist).
  const med = row0.age?.median, usMed = nat.age?.median;
  const ba = row0.education?.bachelors_plus, usBa = nat.education?.bachelors_plus;
  const fb = row0.nativity?.foreign_born ?? row0.nativity?.shares?.foreign_born;
  const usFb = nat.nativity?.foreign_born ?? nat.nativity?.shares?.foreign_born;
  const chip = (v, us, fmt, lbl, tip) => (v == null ? "" : `<div class="cv-cz-chip" title="${esc(tip)}"><b>${fmt(v)}</b><span>${esc(lbl)}</span>${us != null ? `<small>전국 ${fmt(us)}</small>` : ""}</div>`);
  const top = (row0.specialists || []).find((s) => s.ratio >= (data.rule?.specialist_high ?? 1.5));
  const topRow = ROWS.find((r) => r.id === top?.row);
  const great = top && topRow ? `<div class="cv-great" style="--fc:${esc(CATEGORY_COLOR[top.row]?.[top.key] || "#c9a45c")}">
      <span class="cv-great-fig" data-great="${esc(top.row)}|${esc(top.key)}" aria-hidden="true"></span>
      <div><small>두드러진 시민</small><b>${esc(label[top.row]?.[top.key] || top.key)}</b>
      <span>이곳 ${esc(topRow.noun[1])}의 ${pct(top.share, 1)}, 전국 ${pct(top.national, 1)}: 전국 비중의 ${top.ratio.toFixed(1)}배입니다.</span></div></div>` : "";

  const rows = ROWS.map((rd) => {
    const row = row0[rd.id];
    const head = `<div class="cv-cz-h"><b>${esc(rd.title)}</b><span>${esc(rd.sub)}</span></div>`;
    if (!row) {
      return `<div class="cv-cz-row missing" data-row="${rd.id}">${head}
        <p class="muted cv-note">${esc(data.vintage || "표본 조사")}에 ${esc(c.name)}의 이 통계가 공표되지 않아 이 줄은 뺐습니다.</p></div>`;
    }
    const { keys, n, figs, natFigs } = rowModel(rd, row, nat[rd.id], groups, data.figures || {});
    if (!figs) return `<div class="cv-cz-row missing" data-row="${rd.id}">${head}<p class="muted cv-note">이 줄의 집계가 없습니다.</p></div>`;
    const per = row.total / n;
    const cells = [];
    for (const k of keys) {
      for (let j = 0; j < (figs[k] || 0); j++) {
        const sp = specs.get(`${rd.id}|${k}`);
        const mark = sp ? (sp.ratio >= 1 ? "up" : "down") : "";
        // One tab stop per category (its first figure), not one per figure.
        cells.push(`<span class="cv-fig${mark ? ` ${mark}` : ""}" tabindex="${j ? -1 : 0}" role="img" data-k="${esc(k)}" aria-label="${esc(label[rd.id]?.[k] || k)}"></span>`);
      }
    }
    // Legend: every category, with its share, the U.S. share and a chevron for specialists. Categories that
    // round to no figure are still listed (greyed), so nothing silently disappears.
    const legend = keys.map((k) => {
      const sh = row.shares?.[k], us = nat[rd.id]?.shares?.[k];
      const sp = specs.get(`${rd.id}|${k}`);
      const chev = sp ? `<em class="${sp.ratio >= 1 ? "up" : "down"}" title="전국 비중의 ${sp.ratio.toFixed(1)}배">${sp.ratio >= 1 ? "▲" : "▼"}</em>` : "";
      return `<span class="cv-cz-k${figs[k] ? "" : " zero"}" data-k="${esc(k)}" title="${esc(label[rd.id]?.[k] || k)}: ${sh != null ? pct(sh, 1) : "–"}${us != null ? ` (전국 ${pct(us, 1)})` : ""}${figs[k] ? "" : ". 반올림하면 아이콘이 없습니다."}"><i style="background:${esc(CATEGORY_COLOR[rd.id]?.[k] || "#888")}"></i>${esc(SHORT[rd.id]?.[k] || k)} <small>${sh != null ? pct(sh, 0) : "–"}</small>${chev}</span>`;
    }).join("");
    // U.S. comparison bar (shares), aligned with the figures' order.
    const usBar = nat[rd.id]?.shares ? `<div class="cv-cz-us" title="전국 구성, 같은 순서"><span>전국</span><div>${keys.map((k) => {
      const s = nat[rd.id].shares[k] || 0;
      return s > 0 ? `<i style="flex:${s};background:${esc(CATEGORY_COLOR[rd.id]?.[k] || "#888")}" title="${esc(SHORT[rd.id]?.[k] || k)}: 전국 ${pct(s, 1)}"></i>` : "";
    }).join("")}</div></div>` : "";
    const cap = `아이콘 1개 ≈ ${rd.noun[1]} ${compact(per)}명 · 전체 ${compact(row.total)}명${rd.n && !row.figures ? " · 여기서 반올림" : ""}`;
    const extra = rd.id === "age" && med != null ? ` · 중위 연령 ${med.toFixed(1)}세${usMed != null ? ` (전국 ${usMed.toFixed(1)}세)` : ""}` : "";
    return `<div class="cv-cz-row" data-row="${rd.id}" style="--n:${n}">${head}
      <div class="cv-figs" role="group" aria-label="${esc(rd.title)}: ${keys.filter((k) => figs[k]).map((k) => `${SHORT[rd.id]?.[k] || k} ${n}개 중 ${figs[k]}개`).join(", ")}">${cells.join("")}</div>
      ${usBar}
      <div class="cv-cz-out" aria-live="polite" data-default="${esc(cap + extra)}">${esc(cap + extra)}</div>
      <div class="cv-cz-legend">${legend}</div>
    </div>`;
  }).join("");

  const unreliable = row0.reliable === false
    ? `<p class="cv-warn">소도시권: 표본 조사의 오차 범위가 커서 이 수치는 대략적으로 보아야 합니다.</p>` : "";
  return `
    <div class="cv-cz-top">
      ${chip(med, usMed, (v) => v.toFixed(1), "중위 연령", "중위 연령")}
      ${chip(ba, usBa, (v) => pct(v, 0), "학사 이상", "학사 이상 학위가 있는 25세 이상 성인")}
      ${chip(fb, usFb, (v) => pct(v, 0), "해외 출생", "다른 나라에서 태어난 주민")}
    </div>
    ${great}
    ${unreliable}
    <div class="cv-cz${row0.reliable === false ? " unreliable" : ""}">${rows}</div>
    <p class="cv-note">${esc(data.vintage || "표본 조사")}. 각 줄의 합이 맞도록 아이콘 수를 반올림했습니다(최대 나머지 방식). 아이콘에 마우스를 올리거나 탭하면 비중이 보입니다. ▲▼ = 전국 비중의 1.5배 이상 또는 0.67배 이하. 통근은 전체 주민이 아니라 종사자를 셉니다.</p>`;
}

/** Paint the figure canvases and wire the read-outs. */
export function mountCitizens(host, m, data) {
  if (!host || !data?.cities?.[m.city.id]) return;
  const row0 = data.cities[m.city.id];
  const nat = data.national || {};
  const dpr = Math.min(3, Math.max(1, Math.round((devicePixelRatio || 1) * 2) / 2));
  const paintAll = () => {
    host.querySelectorAll(".cv-cz-row[data-row]").forEach((rowEl) => {
      const rid = rowEl.dataset.row;
      rowEl.querySelectorAll(".cv-fig").forEach((el) => {
        const src = figureCanvas(rid, el.dataset.k, 36, dpr);
        const cv = document.createElement("canvas");
        cv.width = src.width;
        cv.height = src.height;
        cv.getContext("2d").drawImage(src, 0, 0);
        el.replaceChildren(cv);
      });
    });
    const g = host.querySelector("[data-great]");
    if (g) {
      const [rid, k] = g.dataset.great.split("|");
      const src = figureCanvas(rid, k, 36, dpr);
      const cv = document.createElement("canvas");
      cv.width = src.width;
      cv.height = src.height;
      cv.getContext("2d").drawImage(src, 0, 0);
      g.replaceChildren(cv);
    }
  };
  paintAll();
  // Once the citizen painter (render/art/people.js) loads, repaint the figures.
  loadPainter().then(() => { if (host.isConnected) paintAll(); });

  host.querySelectorAll(".cv-cz-row[data-row]").forEach((rowEl) => {
    const rid = rowEl.dataset.row;
    const rd = ROWS.find((r) => r.id === rid);
    const row = row0[rid];
    const out = rowEl.querySelector(".cv-cz-out");
    if (!row || !out) return;
    const show = (k) => {
      rowEl.querySelectorAll("[data-k]").forEach((el) => el.classList.toggle("lit", el.dataset.k === k));
      rowEl.classList.toggle("focus", !!k);
      if (!k) {
        out.textContent = out.dataset.default;
        out.classList.remove("on");
        return;
      }
      const sh = row.shares?.[k], us = nat[rid]?.shares?.[k];
      out.innerHTML = `${esc(sentence(rid, k, sh, us, m.city.name, rd.noun))}<small>${sh != null ? pct(sh, 1) : "–"} (이곳)${us != null ? ` · 전국 ${pct(us, 1)}` : ""}${row.counts?.[k] != null ? ` · 약 ${compact(row.counts[k])}명` : ""}</small>`;
      out.classList.add("on");
    };
    let pinned = null;
    rowEl.addEventListener("pointerover", (e) => {
      const el = e.target.closest("[data-k]");
      if (el && rowEl.contains(el)) show(el.dataset.k);
    });
    rowEl.addEventListener("pointerleave", () => show(pinned));
    rowEl.addEventListener("focusin", (e) => {
      const el = e.target.closest("[data-k]");
      if (el) show(el.dataset.k);
    });
    rowEl.addEventListener("focusout", () => show(pinned));
    // A tap pins the category (phones have no hover); another tap on it lets go.
    rowEl.addEventListener("click", (e) => {
      const el = e.target.closest("[data-k]");
      if (!el) return;
      pinned = pinned === el.dataset.k ? null : el.dataset.k;
      show(pinned);
    });
  });
}
