// The Almanac: what every number means and exactly where it comes from.
import { resolveTables } from "../terrain.js";
import { esc } from "../format.js";
import { parseHex, luminance } from "../color.js";
import { icon, glyph } from "./icon.js";

const COVER_ICON = { forest_deciduous: "l-forest", forest_evergreen: "l-forest", forest_mixed: "l-forest", cropland: "l-farmland", pasture: "l-farmland", urban: "l-developed" };
// Glyph colour that reads on a resource medallion (dark on light faces such as nuclear yellow or silver).
const inkOn = (hex) => {
  try { return /^#[0-9a-f]{6}$/i.test(hex || "") && luminance(parseHex(hex)) > 0.4 ? "#1c1710" : "#f8f0d8"; } catch { return "#f8f0d8"; }
};
const CATEGORY = { energy: "에너지", mineral: "광물", agri: "농업" };
// Page names stay the keys (pedia.open("Yields") elsewhere); these are the labels shown in the nav.
const PAGE_LABEL = { "About this map": "이 지도에 대해", Yields: "산출", States: "시도", Terrain: "지형", Lenses: "렌즈", Resources: "자원", Sources: "출처" };

export function initPedia(data) {
  const modal = document.getElementById("pedia");
  const card = modal.querySelector(".modal-card");
  const nav = document.getElementById("pedia-nav");
  const body = document.getElementById("pedia-body");
  const srcName = (id) => data.sources?.find((s) => s.id === id)?.title || id || "";
  let restoreFocus = null;

  const h2 = (ic, fb, text) => `<h2>${icon(ic, fb, { size: 24 })}<span>${esc(text)}</span></h2>`;

  const pages = {
    "About this map": () => `
      ${h2("pedia", "📖", "이 지도에 대해")}
      <p>실제 대한민국을 전략 게임처럼 그린 지도입니다. Andrej Karpathy의 usaciv(MIT)를 바탕으로 한국 공공 데이터를 넣었습니다. 지어낸 것은 없습니다. 모든 타일, 도시,
      수치는 공개 데이터에서 왔으며 <i>출처</i> 페이지에 정리돼 있습니다.</p>
      <h4>만든 방법</h4>
      <p>대한민국을 알베르스 정적 투영으로 펼친 뒤(헥스 하나가 약 8 km가 되도록 축척 조정) ${data.world.grid.cols}×${data.world.grid.rows}
      개의 헥스로 나눴습니다. 각 헥스는 7곳 표본(가운데와 꼭짓점 쪽 6곳)의 다수결로 시도를 정하고, 시군구는 가운데 표본이 같은 시도면 그 시군구, 아니면 그 시도 표본 중 가장 많은 시군구로 정합니다. 독도는 헥스보다 훨씬 작지만 예외로 육지 헥스로 넣었습니다.
      지형은 각 헥스 안의 고도 표본으로 정합니다.</p>
      <p><b>도시</b>는 GeoNames에 실린 인구 5만 명 이상의 장소를 시·군 단위로 묶은 것입니다. 시·군마다 인구가 가장 많은
      장소의 위치와 인구를 씁니다.</p>
      <h4>조작법</h4>
      <p>드래그 또는 화살표 키 / WASD로 이동 · 스크롤, +/– 또는 더블클릭으로 확대·축소 · 도시나 시도를 클릭해 열기 ·
      / 또는 ⌘K로 검색 · L로 렌즈 바꾸기 · R로 자원 보이기/숨기기 · ?로 전체 단축키 보기 · Esc로 닫기.</p>
      <p>주소창에는 언제나 지금 보고 있는 화면(렌즈, 선택, 시점)의 링크가 들어 있습니다. <i>공유</i>로 링크를 복사하거나
      그림을 내려받을 수 있습니다.</p>`,
    Yields: () => `
      ${h2("y-production", "⚙️", "산출")}
      <p>문명 게임의 산출을 실제 지표에 대응시켰습니다. 일자리 기반 산출은 해당 산업에 종사하는 <i>주민</i> 수입니다
      (일하는 곳이 아니라 사는 곳 기준). <b>금은 GDP</b>로, 일한 곳 기준으로 센 연간 생산액입니다.</p>
      <table>${data.nation.yields.map((y) => `<tr><td class="ic" style="color:${esc(y.color)}">${glyph(y, 26)}</td><td><b style="color:${esc(y.color)}">${esc(y.label)}${y.key === "gold" ? " (GDP)" : ""}</b><br>${esc(y.description)}</td></tr>`).join("")}</table>
      <h4>생활·주거</h4>
      <p>실업률 = 실업자 ÷ 경제활동인구. 임대료 ÷ 소득 = 월 임대료 중앙값 × 12 ÷ 가구 소득 중앙값으로, 대략적인
      주거비 부담 신호이며 가구 단위 부담률은 아닙니다.</p>`,
    States: () => `
      ${h2("terrain", "🗺️", "시도")}
      <p>도시가 없는 육지 헥스를 클릭하면 그 시도가 열립니다. 시도의 수치는 도시와 같은 출처(${esc(data.nation.vintage)}${data.nation.gdp_vintage ? `; GDP: ${esc(data.nation.gdp_vintage)}` : ""})의
      시도 전체 값입니다. 도시들의 합이 아니므로 농촌 지역도 들어갑니다.</p>
      <p><b>순위</b>는 16개 시도를 비교합니다. 1이 가장 큽니다.</p>
      <p>여러 시도에 걸친 도시는 걸친 시도마다 표시하며, 도시 전체의 수치를 씁니다.</p>
      ${data.states ? "" : `<p class="muted">이 데이터 빌드에는 states.json이 없어 시도 패널에 이름과 도시만 나옵니다.</p>`}`,
    Terrain: () => {
      const t = data.w?.tables || resolveTables(data.world.tables);
      const hasCover = Array.isArray(data.world.cover);
      const row = (x) => `<tr><td class="nm">${x.color ? `<span class="swatch" style="background:${esc(x.color)}"></span>` : ""}${
        COVER_ICON[x.key] ? icon(COVER_ICON[x.key], "", { size: 15 }) + " " : ""}<b>${esc(x.name)}</b></td><td>${esc(x.rule || "")}</td></tr>`;
      return `
      ${h2("terrain", "🗺️", "지형")}
      <p>각 헥스의 고도는 그 안에 있는 ETOPO 2022(15″) 고도 표본의 평균입니다. 기복은 그 표본들의 거칠기(고도 표준편차)로
      정하며 기준은 아래 표에 있습니다. 음영은 이웃 헥스와의 고도 차이로 정하고, 빛은 북서쪽에서
      비춥니다.</p>
      <h4>${icon("l-forest", "🌲", { size: 16 })} 토지 피복</h4>
      ${hasCover
        ? `<p>각 헥스의 바탕색은 주된 토지 피복 분류, 곧 헥스 안 육지 표본에서 가장 많은 분류입니다.
           작은 기호는 섞인 정도를 보여 줍니다. 나무는 숲 비율에 따라 많아지고, 밭·갈대·관목·풀포기는 각각 농경지,
           습지, 관목지, 초지를 나타냅니다.</p>
           <table>${t.cover.filter((x) => x.id > 0).map(row).join("")}</table>`
        : `<p class="muted">이 데이터 빌드에는 아직 토지 피복 레이어가 없어 육지를 고도에 따라 칠합니다.</p>`}
      <h4>기복</h4>
      <table>${t.relief.map(row).join("")}</table>
      <h4>${icon("r-hydro", "💧", { size: 16 })} 물</h4>
      <table>${t.water.filter((x) => x.id > 0).map(row).join("")}</table>
      <h4>국경 밖</h4>
      <p class="muted">대한민국 밖의 땅은 옅은 안개를 씌워 그립니다. 주변을 알아보기 쉽게 보여 줄 뿐 자세히 그리지는
      않습니다.</p>`;
    },
    Lenses: () => `
      ${h2("layers", "▤", "렌즈")}
      <p>렌즈는 지도를 한 가지 지표로 다시 칠합니다${data.lenses.vintage ? ` (${esc(data.lenses.vintage)})` : ""}. 국토 렌즈(토지 피복, 고도)는
      각 헥스 안의 표본에서 바로 계산합니다. 시군구 통계로 만든 렌즈는 헥스마다 7개 지점(중심 + 6)을 표본으로 삼아,
      값이 있는 시군구 표본의 평균을 씁니다.</p>
      <p>범례는 값마다 헥스가 몇 개인지 보여 줍니다. 범례 위에 마우스를 올리거나 드래그하면 그 범위만 지도에 표시합니다.</p>
      ${(data.lenses.groups || [{ id: null, name: "" }]).map((g) => {
        const ls = data.lenses.lenses.filter((l) => !g.id || l.group === g.id);
        if (!ls.length) return "";
        return `${g.name ? `<h3 class="grp">${icon(`g-${g.id}`, "", { size: 16 })} ${esc(g.name)}</h3>` : ""}${ls.map((l) => `
          <div class="lens-entry"><div class="le-ic">${glyph(l, 26)}</div><div>
          <h4>${esc(l.name)}</h4><p>${esc(l.description)}<br>
          <i class="le-ramp" style="background:linear-gradient(90deg, ${(l.ramp || []).map(esc).join(",")})"></i>
          <span class="muted">척도: ${l.scale === "log" ? "로그" : l.scale === "linear" ? "선형" : esc(l.scale)}, ${l.domain[0].toLocaleString()}–${l.domain[1].toLocaleString()} ${esc(l.unit)}${
            l.higher_is === "good" ? " · 높을수록 좋음" : l.higher_is === "bad" ? " · 높을수록 나쁨" : ""}${l.source ? " · " + esc(srcName(l.source)) : ""}</span></p></div></div>`).join("")}`;
      }).join("")}`,
    Resources: () => {
      const r = data.resources;
      if (!r?.types?.length) return `${h2("resources", "⛏️", "자원")}<p class="muted">이 데이터 빌드에는 자원 레이어가 없습니다.</p>`;
      const count = new Map();
      for (const it of r.items || []) count.set(it.type, (count.get(it.type) || 0) + 1);
      const cats = [...new Set(r.types.map((t) => t.category || "other"))];
      return `
      ${h2("resources", "⛏️", "자원")}
      <p>자원은 나라의 큰 발전소, 광산, 유전·가스전을 그 위치의 타일에 표시합니다.
      의미 있는 곳만 보여 주며, 종류별 기준은 설명에 있습니다. 축소하면 헥스마다 순위가 가장 높은 자원 하나만 보이고,
      확대하면 더 많이 보입니다. <b>R</b>을 누르면 보이거나 숨깁니다.</p>
      ${cats.map((c) => `<h4>${esc(CATEGORY[c] || c)}</h4><table class="res-table">
        <tr><th></th><th>종류</th><th>기준</th><th>개수</th></tr>
        ${r.types.filter((t) => (t.category || "other") === c).map((t) => `<tr>
          <td class="ic"><span class="res-ic" style="background:${esc(t.color || "#24384f")};color:${inkOn(t.color)}">${glyph(t, 20)}</span></td>
          <td class="nm"><b>${esc(t.name)}</b>${t.unit ? `<br><span class="muted">값 단위: ${esc(t.unit)}</span>` : ""}</td>
          <td>${esc(t.description || "")}<br><span class="muted">출처: ${esc(srcName(t.source))}</span></td>
          <td class="num">${count.get(t.id) || 0}</td></tr>`).join("")}</table>`).join("")}`;
    },
    Sources: () => `
      ${h2("pedia", "📖", "출처")}
      ${data.sources.map((s) => `
        <h4>${esc(s.title)}</h4>
        <p>${esc(s.description)}<br>
        <span class="muted">${esc(s.publisher)} · ${esc(s.license)}${s.vintage ? " · " + esc(s.vintage) : ""} ·
        <a href="${esc(s.homepage)}" target="_blank" rel="noopener">홈페이지</a></span></p>
        <table>${(s.files || []).map((f) => `<tr><td><code>${esc(f.url)}</code></td><td class="muted" style="white-space:nowrap">${esc((f.retrieved || "").slice(0, 10))}<br>${((f.bytes || 0) / 1e6).toFixed(1)} MB</td></tr>`).join("")}</table>`).join("")}`,
  };

  const show = (name) => {
    if (!pages[name]) name = "About this map";
    body.innerHTML = pages[name]();
    body.scrollTop = 0;
    nav.querySelectorAll("button").forEach((b) => {
      const on = b.dataset.page === name;
      b.classList.toggle("active", on);
      b.setAttribute("aria-current", on ? "page" : "false");
    });
  };
  nav.innerHTML = `<div class="hd">연감</div>` + Object.keys(pages).map((p) => `<button data-page="${esc(p)}">${esc(PAGE_LABEL[p] || p)}</button>`).join("");
  nav.onclick = (e) => {
    const b = e.target.closest("button[data-page]");
    if (b) show(b.dataset.page);
  };
  const close = () => {
    if (modal.hidden) return;
    modal.hidden = true;
    if (restoreFocus && document.contains(restoreFocus)) restoreFocus.focus();
    restoreFocus = null;
  };
  modal.onclick = (e) => {
    if (e.target === modal || e.target.closest("[data-close]")) close();
  };
  // Keep Tab inside the dialog.
  modal.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const f = [...card.querySelectorAll("button, a[href], [tabindex]:not([tabindex='-1'])")].filter((x) => x.offsetParent);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  return {
    open(page = "About this map") {
      if (modal.hidden) restoreFocus = document.activeElement;
      show(page);
      modal.hidden = false;
      (nav.querySelector("button.active") || card.querySelector("[data-close]"))?.focus();
    },
    close,
    get isOpen() {
      return !modal.hidden;
    },
  };
}
