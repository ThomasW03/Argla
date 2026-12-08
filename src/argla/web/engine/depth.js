// Profondeur du décor.
//
// Une IA d'estimation de profondeur (Depth Anything V2, exécutée dans le navigateur) donne une
// carte de « disparité » relative : clair = proche, sombre = loin, sans unité. On la recale sur
// la géométrie connue de la scène : sous l'horizon, le sol est un plan à `camera.height` mètres
// sous les yeux, donc sa distance exacte est connue pixel par pixel. Une régression linéaire
// 1/z ≈ a·disparité + b sur les pixels de sol donne l'échelle pour toute l'image.
//
// Ce module est pur (pas de DOM ni de three.js) : la calibration est testée en Node.

export const MAX_DEPTH = 600; // au-delà : le ciel / l'infini (le dôme de la scène 3D)

/** Distance exacte du sol (mètres, le long de l'axe de visée) pour une ligne d'écran, ou Infinity. */
export function groundDepth(v, cam) {
  // v : 0 en haut de l'image, 1 en bas ; f en fraction de la hauteur d'image
  const f = 0.5 / Math.tan(((cam.fov * Math.PI) / 180) / 2);
  const dy = v - cam.horizon;
  return dy > 1e-4 ? (f * cam.height) / dy : Infinity;
}

/**
 * Calibre la disparité (0..255, tableau w×h) sur le sol.
 * Renvoie { a, b, n } tels que 1/z = a·d + b ; n = nombre de pixels utilisés.
 */
export function calibrate(disp, w, h, cam) {
  // échantillons du bas de l'image (surtout du sol) : disparité d -> inverse de la distance du sol
  const ds = [], inv = [];
  const y0 = Math.ceil((cam.horizon + (1 - cam.horizon) * 0.35) * h);
  for (let y = y0; y < h; y += 2) {
    const iv = 1 / groundDepth((y + 0.5) / h, cam);
    for (let x = 0; x < w; x += 3) { ds.push(disp[y * w + x]); inv.push(iv); }
  }
  const fit = (keep) => {
    let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
    for (let i = 0; i < ds.length; i++) if (keep[i]) { const d = ds[i], v = inv[i]; sx += d; sy += v; sxx += d * d; sxy += d * v; n++; }
    const den = n * sxx - sx * sx;
    if (n < 20 || Math.abs(den) < 1e-9) return null;
    const a = (n * sxy - sx * sy) / den;
    return { a, b: (sy - a * sx) / n, n };
  };
  // régression robuste : les objets posés au sol (rochers, murs…) ne sont pas du sol, on écarte
  // à chaque tour les points les plus éloignés de la droite
  let keep = new Array(ds.length).fill(true), res = fit(keep);
  for (let it = 0; it < 3 && res; it++) {
    const err = ds.map((d, i) => Math.abs(res.a * d + res.b - inv[i]));
    const sorted = [...err].sort((p, q) => p - q);
    const cut = sorted[Math.floor(sorted.length * 0.7)];
    keep = err.map((e) => e <= cut);
    res = fit(keep) || res;
  }
  if (!res) return { a: 0, b: 1 / 20, n: ds.length };
  if (res.a <= 0) return { a: 1 / (255 * 2), b: 0, n: res.n }; // carte inversée ou plate : repli prudent
  return res;
}

/** Distance d'un pixel : calibrée, puis recollée au sol quand c'est du sol. */
export function depthAt(d, v, cal, cam) {
  const inv = cal.a * d + cal.b;
  let z = inv > 1 / MAX_DEPTH ? 1 / inv : MAX_DEPTH;
  const zg = groundDepth(v, cam);
  if (zg < Infinity) {
    // pas « sous » le sol ; le sol reste plat. La tolérance grandit avec la distance, car l'estimation
    // devient imprécise au loin (sinon le sol lointain se morcelle).
    const tol = 0.07 + 0.18 * Math.min(1, zg / 30);
    if (z > zg || Math.abs(z - zg) / zg < tol) z = zg;
  }
  return Math.min(z, MAX_DEPTH);
}

/** Disparité seuil correspondant à une distance z (pour masquer ce qui est derrière). */
export function dispForDepth(z, cal) {
  return cal.a > 0 ? (1 / z - cal.b) / cal.a : Infinity;
}
