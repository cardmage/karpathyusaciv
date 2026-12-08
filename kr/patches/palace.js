// --- the palace (Korea build: replaces usaciv's domed capitol, obelisk and mall) ----------------------------------
// A Gyeongbokgung-like complex drawn in the same iso conventions as the rest of this file: a stone-paved court
// (bakseok) on the capitol's plaza and mall, a main hall on a two-tier stone terrace with a double hip-and-gable
// roof, a stone gate tower (Gwanghwamun-like) at the far end of the approach, and pines along it.
const PAL = {
  granite: [198, 192, 178], granite2: [178, 172, 158], court: [210, 202, 182], courtLine: [168, 160, 142],
  tile: [70, 74, 80], wood: [146, 52, 40], green: [64, 122, 104],
};

function paintPalaceGround(p, C) {
  const g = p.g;
  fillPoly(g, foot(0, 0, C.half, C.half), css(PAL.granite2));
  fillPoly(g, foot(0, 0, C.half * 0.9, C.half * 0.9), css(PAL.court));
  const mu = (C.mallFrom + C.mallTo) / 2, mh = (C.mallTo - C.mallFrom) / 2;
  const [mx, my] = iso(mu, 0);
  fillPoly(g, foot(mx, my, mh, C.mallHalf), css(PAL.court));
  if (p.detail >= 1) {
    // the royal road: a raised centre walk from the gate to the hall
    const [ax, ay] = iso(C.q * 1.6, 0), [bx, by] = iso(C.mallTo, 0);
    g.beginPath();
    g.moveTo(ax, ay);
    g.lineTo(bx, by);
    g.strokeStyle = css(PAL.courtLine, 0.9);
    g.lineWidth = Math.max(p.px(1.2), C.q * 0.28);
    g.stroke();
  }
}

/** A hip-and-gable roof over footprint F (from foot()) whose eaves sit at height z: rise hr, ridge along A (0) or B (1),
 * corners lifted (the upturned eaves) and eave lines sagging between them. */
function palaceRoof(p, F, z, hr, along, color) {
  const g = p.g;
  const [cx, cy] = [(F[0][0] + F[2][0]) / 2, (F[0][1] + F[2][1]) / 2];
  const lift = hr * 0.22;
  const T = F.map((q) => up(q, z + lift)); // eave corners, lifted
  // ridge: 55% of the long side, over the centre
  const mid = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const ctr = [cx, cy - z - hr];
  const [N, E, S, W] = F;
  const halfA = [(E[0] - N[0]) / 2, (E[1] - N[1]) / 2]; // N→E runs along A
  const halfB = [(W[0] - N[0]) / 2, (W[1] - N[1]) / 2]; // N→W runs along B
  const h = along === 0 ? halfA : halfB;
  const r0 = [ctr[0] - h[0] * 0.55, ctr[1] - h[1] * 0.55], r1 = [ctr[0] + h[0] * 0.55, ctr[1] + h[1] * 0.55];
  // faces: [corner i, corner j, ridge points...]; each eave edge between two corners
  const [Nt, Et, St, Wt] = T;
  const faces = along === 0
    ? [[Nt, Et, [r1, r0]], [Et, St, [r1]], [St, Wt, [r0, r1]], [Wt, Nt, [r0]]]
    : [[Nt, Et, [r0]], [Et, St, [r1, r0]], [St, Wt, [r1]], [Wt, Nt, [r0, r1]]];
  faces.sort((a, b) => (a[0][1] + a[1][1]) - (b[0][1] + b[1][1])); // back to front
  for (const [a, b, rs] of faces) {
    const m = mid(a, b, 0.5);
    const sag = [m[0], m[1] + lift * 0.9];
    const front = (a[1] + b[1]) / 2 > cy - z;
    const left = (a[0] + b[0]) / 2 < cx;
    const col = !front ? shade(color, 0.22) : left ? shade(color, 0.1) : shade(color, -0.3);
    g.beginPath();
    g.moveTo(a[0], a[1]);
    g.quadraticCurveTo(sag[0], sag[1], b[0], b[1]);
    // b → nearest ridge point → (other ridge point) → a
    const near = (pt) => rs.slice().sort((u, v) => Math.hypot(u[0] - pt[0], u[1] - pt[1]) - Math.hypot(v[0] - pt[0], v[1] - pt[1]));
    const rb = near(b)[0];
    g.lineTo(rb[0], rb[1]);
    if (rs.length > 1) {
      const ra = near(a)[0];
      g.lineTo(ra[0], ra[1]);
    }
    g.closePath();
    g.fillStyle = css(col);
    g.fill();
    if (p.detail >= 1) {
      g.strokeStyle = css(shade(color, -0.45), 0.7);
      g.lineWidth = p.px(0.5);
      g.stroke();
    }
  }
  // ridge line
  g.beginPath();
  g.moveTo(r0[0], r0[1]);
  g.lineTo(r1[0], r1[1]);
  g.strokeStyle = css(shade(color, -0.5));
  g.lineWidth = Math.max(p.px(0.8), hr * 0.08);
  g.stroke();
}

/** A pavilion body: red posts with a green-blue (dancheong) band under the eaves. */
function palaceBody(p, F, z0, h) {
  p.box(F, z0, h, PAL.wood, { outline: false });
  if (p.detail >= 1) {
    const band = F.map((q) => up(q, z0 + h * 0.78));
    const top = F.map((q) => up(q, z0 + h));
    fillPoly(p.g, [band[3], band[2], top[2], top[3]], css(PAL.green));
    fillPoly(p.g, [band[2], band[1], top[1], top[2]], css(shade(PAL.green, -0.3)));
  }
}

/** Items to draw in depth order for the palace: [{y, draw()}]. */
function palaceItems(p, C) {
  const items = [];
  const q = C.q;
  // pines along the approach
  if (p.detail >= 1) {
    const nT = Math.max(2, Math.floor((C.mallTo - C.mallFrom - q) / Math.max(q * 1.1, p.px(6))));
    for (let k = 0; k <= nT; k++) {
      const u = C.mallFrom + q * 0.6 + ((C.mallTo - C.mallFrom - q * 2.2) * k) / nT;
      for (const sv of [-0.95, 0.95]) {
        const [tx, ty] = iso(u, sv * C.mallHalf);
        items.push({ y: ty, draw: () => p.tree(tx, ty, Math.max(q * 0.22, p.px(1.6)), true) });
      }
    }
  }
  // the gate tower at the far end: a granite base with three arches and a two-tier pavilion on top
  const [gx, gy] = iso(C.mallTo - q * 0.7, 0);
  items.push({
    y: gy,
    draw: () => {
      const Fb = foot(gx, gy, q * 0.45, q * 1.35);
      const hb = q * 0.62;
      p.shadow(Fb, q * 1.6);
      p.box(Fb, 0, hb, PAL.granite, { outline: false });
      if (p.detail >= 1) {
        // arches on the face toward the viewer's right (the approach side)
        const [, E, S] = Fb;
        for (const t of [0.3, 0.5, 0.7]) {
          const bx = S[0] + (E[0] - S[0]) * t, by = S[1] + (E[1] - S[1]) * t;
          p.g.beginPath();
          p.g.ellipse(bx, by - hb * 0.42, q * 0.1, hb * 0.38, 0, Math.PI, 0);
          p.g.lineTo(bx + q * 0.1, by);
          p.g.lineTo(bx - q * 0.1, by);
          p.g.closePath();
          p.g.fillStyle = "rgba(40,36,32,.75)";
          p.g.fill();
        }
      }
      const Fp = foot(gx, gy, q * 0.32, q * 1.0);
      palaceBody(p, Fp, hb, q * 0.34);
      palaceRoof(p, foot(gx, gy, q * 0.5, q * 1.2), hb + q * 0.34, q * 0.34, 1, PAL.tile);
      const Fp2 = foot(gx, gy, q * 0.22, q * 0.75);
      palaceBody(p, Fp2, hb + q * 0.62, q * 0.26);
      palaceRoof(p, foot(gx, gy, q * 0.4, q * 0.95), hb + q * 0.88, q * 0.38, 1, PAL.tile);
    },
  });
  // the main hall: two-tier terrace, red-posted hall, double roof (ridge across the approach, i.e. along B)
  items.push({
    y: 0,
    draw: () => {
      const T1 = foot(0, 0, q * 1.55, q * 2.3), T2 = foot(0, 0, q * 1.25, q * 1.9);
      p.shadow(T1, q * 1.9);
      p.box(T1, 0, q * 0.16, PAL.granite2, { outline: false });
      p.box(T2, q * 0.16, q * 0.16, PAL.granite, { outline: false });
      const z = q * 0.32;
      const Fh = foot(0, 0, q * 0.8, q * 1.45);
      palaceBody(p, Fh, z, q * 0.5);
      palaceRoof(p, foot(0, 0, q * 1.05, q * 1.75), z + q * 0.5, q * 0.42, 1, PAL.tile);
      const Fu = foot(0, 0, q * 0.55, q * 1.1);
      palaceBody(p, Fu, z + q * 0.84, q * 0.34);
      palaceRoof(p, foot(0, 0, q * 0.85, q * 1.45), z + q * 1.18, q * 0.62, 1, PAL.tile);
    },
  });
  return items;
}

