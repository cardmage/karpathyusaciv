// Keyboard & mouse cheat-sheet.
import { icon } from "../ui/icon.js";

const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
const MOD = isMac ? "⌘" : "Ctrl";

const ROWS = [
  ["이동", [
    [["드래그", "←↑→↓", "WASD"], "지도 이동"],
    [["스크롤", "+", "–"], "확대·축소"],
    [["더블클릭"], "그 지점 확대"],
    [["두 손가락"], "벌리거나 모아 확대·축소, 드래그로 이동 (터치)"],
    [["미니맵"], "클릭하거나 드래그해 그곳으로 이동"],
  ]],
  ["탐색", [
    [["도시 클릭"], "도시 화면 열기"],
    [["육지 클릭"], "그 시도 열기"],
    [["/", `${MOD} K`], "도시와 시도 검색"],
    [["L", "Shift L"], "다음 / 이전 렌즈"],
    [["범례"], "눈금 위에 마우스를 올리거나 드래그해 그 범위만 표시"],
    [["R"], "자원 보이기/숨기기"],
  ]],
  ["패널", [
    [["?"], "이 도움말"],
    [["Esc"], "도움말, 검색, 연감을 닫고, 그다음 패널 닫기"],
  ]],
];

export function initHelp() {
  const modal = document.getElementById("help");
  if (!modal) return { open() {}, close() {}, get isOpen() { return false; } };
  const card = modal.querySelector(".help-card");
  let restore = null;
  card.innerHTML = `
    <button class="icon-btn help-close" data-close aria-label="도움말 닫기">${icon("close", "✕", { size: 13 })}</button>
    <h2 id="help-title">${icon("help", "?", { size: 22 })}<span>조작법</span></h2>
    <div class="help-cols">${ROWS.map(([title, rows]) => `
      <section><h3>${title}</h3>${rows.map(([keys, what]) => `
        <div class="help-row"><span class="keys">${keys.map((k) => `<kbd>${k}</kbd>`).join("")}</span><span>${what}</span></div>`).join("")}
      </section>`).join("")}</div>
    <p class="help-foot">모든 수치는 공개 데이터에서 왔습니다. 출처는 <b>연감</b>에서 볼 수 있습니다.
      주소창의 링크를 열면 언제나 지금 이 화면이 그대로 다시 열립니다.
      소스 코드: <a href="https://karpathy.ai/usaciv/usaciv-source.zip">usaciv-source.zip</a> (Andrej Karpathy, MIT). 이 한국판은 그 코드에 한국 데이터를 넣어 만들었습니다.</p>`;

  const close = () => {
    if (modal.hidden) return;
    modal.hidden = true;
    if (restore && document.contains(restore)) restore.focus();
    restore = null;
  };
  modal.addEventListener("click", (e) => {
    if (e.target === modal || e.target.closest("[data-close]")) close();
  });
  modal.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    e.preventDefault(); // the only focusable control is the close button
    card.querySelector("[data-close]").focus();
  });

  return {
    open() {
      if (!modal.hidden) return;
      restore = document.activeElement;
      modal.hidden = false;
      card.querySelector("[data-close]").focus();
    },
    close,
    toggle() { modal.hidden ? this.open() : close(); },
    get isOpen() { return !modal.hidden; },
  };
}
