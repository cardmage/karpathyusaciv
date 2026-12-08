// Map-art extension: tile improvements (Interstates and major highways, railroads, ports, airports),
// military forts and restricted ground, wonders and protected land, and freight trade routes, each as a static layer
// drawn into the cached map (nothing animates; an idle map draws no frames), with a switch in the "Map" menu.
//
// Data: infrastructure.json, military.json, wonders.json and trade.json (loaded eagerly by main.js right after the
// first frame; app.loadData returns the same promise). A missing file (null) leaves its layers off and their switches
// harmless. Defaults: roads, rail, ports & airports, military and wonders on (roads, rail and hubs only from the region
// view in: see each layer's minRpx), trade routes off.
import { createModel } from "./model.js";
import { makeLayers } from "./layers.js";
import { tips } from "./tips.js";

const TOGGLES = [
  { id: "roads", label: "도로", icon: "t-road", def: true, title: "고속도로와 주요 간선도로 (Natural Earth, 지도 장식)", layers: ["roads"] },
  { id: "rail", label: "철도", icon: "t-rail", def: true, title: "주요·보조 철도 노선 (Natural Earth, 지도 장식)", layers: ["rail"] },
  { id: "hubs", label: "항만·공항", icon: "d-harbor", def: true, title: "물동량 기준 주요 항만, 주요 여객·화물 공항", layers: ["hubs"] },
  { id: "military", label: "군사", icon: "m-army", def: true, title: "군 시설은 요새로, 가장 큰 훈련장은 제한 구역으로 표시", layers: ["forts", "restricted", "plates"] },
  { id: "wonders", label: "불가사의", icon: "w-landmark", def: true, title: "방문객이 가장 많은 공원, 상위 연구 대학, 엄선한 명소", layers: ["wonders", "protected", "plates"] },
  { id: "trade", label: "교역로", icon: "t-trade", def: false, title: "시도 간 최대 화물 흐름 40개 (추정치)", layers: ["trade"] },
];

export function install(app) {
  const model = createModel(app.w);
  const on = Object.fromEntries(TOGGLES.map((t) => [t.id, t.def]));
  const layers = makeLayers(model, on, { tips, app });
  for (const l of layers) app.registerStaticLayer(l);

  for (const t of TOGGLES) {
    app.ui.addMapToggle({
      id: t.id, label: t.label, icon: t.icon, title: t.title, default: t.def,
      get: () => on[t.id],
      set: (v) => {
        on[t.id] = !!v;
        app.requestDraw();
      },
    });
  }

  const apply = (name, data) => {
    model.setData(name, data);
    app.requestDraw();
  };
  for (const name of ["infrastructure", "military", "wonders", "trade"]) {
    if (app.data[name] !== undefined) apply(name, app.data[name]);
    else app.loadData(name).then((d) => apply(name, d), (err) => console.warn(`map layers: ${name} failed to load`, err));
  }

  // For debugging and the gallery: the model and switches.
  app.mapArt = { model, on, layers };
}
