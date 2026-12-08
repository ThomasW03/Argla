// Bibliothèque de textures procédurales, toutes raccordables (elles se répètent sans couture).
//
// Chaque texture est d'abord une carte de hauteur (0 = creux, 1 = bosse). On en tire :
//  - une carte de normales (le relief que la lumière accroche),
//  - une carte de détail en niveaux de gris (creux assombris = « salissure »), teintée par la
//    couleur du matériau,
//  - une carte de rugosité (les creux plus mats, les bosses plus polies).

import * as THREE from "three";

export const TEXTURES = {
  aucune: { label: "Aucune" },
  ecailles: { label: "Écailles", scale: 6 },
  gravures: { label: "Gravures (arabesques)", scale: 3 },
  martele: { label: "Métal martelé", scale: 4 },
  pierre: { label: "Pierre", scale: 2 },
  cuir: { label: "Cuir", scale: 5 },
  stries: { label: "Stries (cornes, griffes)", scale: 6 },
  meches: { label: "Mèches (cheveux, crinière)", scale: 3 },
  tissu: { label: "Tissu tissé", scale: 10 },
};

const N = 256; // résolution d'une tuile

// ------------------------------------------------------------- bruits périodiques
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** Bruit de valeur raccordable : grille de période `p`. */
function valueNoise(p, seed) {
  const r = rng(seed);
  const g = Array.from({ length: p * p }, r);
  const at = (i, j) => g[((j % p) + p) % p * p + (((i % p) + p) % p)];
  const fade = (t) => t * t * (3 - 2 * t);
  return (u, v) => { // u, v dans [0, 1)
    const x = u * p, y = v * p, i = Math.floor(x), j = Math.floor(y), fx = fade(x - i), fy = fade(y - j);
    const a = at(i, j), b = at(i + 1, j), c = at(i, j + 1), d = at(i + 1, j + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
}

function fbm(octaves, base, seed) {
  const layers = Array.from({ length: octaves }, (_, k) => valueNoise(base << k, seed + k * 101));
  return (u, v) => {
    let s = 0, amp = 0.5, tot = 0;
    for (const n of layers) { s += n(u, v) * amp; tot += amp; amp *= 0.5; }
    return s / tot;
  };
}

/** Bruit cellulaire (distance au point le plus proche), raccordable. */
function worley(cells, seed) {
  const r = rng(seed);
  const pts = Array.from({ length: cells * cells }, (_, k) => [(k % cells + r()) / cells, (Math.floor(k / cells) + r()) / cells]);
  return (u, v) => {
    const ci = Math.floor(u * cells), cj = Math.floor(v * cells);
    let d1 = 9, d2 = 9;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const i = ci + di, j = cj + dj;
      const p = pts[((j % cells) + cells) % cells * cells + (((i % cells) + cells) % cells)];
      const px = p[0] + Math.floor(i / cells), py = p[1] + Math.floor(j / cells);
      const d = Math.hypot(u - px, v - py) * cells;
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
    return [d1, d2];
  };
}

// ------------------------------------------------------------- cartes de hauteur
function heightField(type, seed = 3) {
  const H = new Float32Array(N * N);
  const set = (f) => { for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) H[y * N + x] = f(x / N, y / N); };

  if (type === "ecailles") {
    // rangées d'écailles arrondies qui se chevauchent (les plus basses passent devant)
    const rows = 8, cols = 8;
    set((u, v) => {
      let best = 0;
      const r = Math.floor(v * rows);
      for (let rr = r; rr <= r + 1; rr++) {
        const off = rr % 2 ? 0.5 / cols : 0;
        const cu = Math.round((u - off) * cols) / cols + off;
        for (const c of [cu - 1 / cols, cu, cu + 1 / cols]) {
          const dx = ((u - c + 1.5) % 1 - 0.5) * cols, dy = (v - rr / rows) * rows;
          if (dy > 0.05) continue;
          const d = Math.hypot(dx / 0.62, dy / 1.0);
          if (d < 1) best = Math.max(best, (1 - d * d) * 0.85 + 0.15 * (rr - v * rows));
        }
      }
      return best;
    });
  } else if (type === "martele") {
    const r = rng(seed);
    H.fill(1);
    for (let k = 0; k < 90; k++) {
      const cx = r(), cy = r(), rad = 0.04 + r() * 0.07, depth = 0.25 + r() * 0.35;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const dx = ((x / N - cx + 1.5) % 1) - 0.5, dy = ((y / N - cy + 1.5) % 1) - 0.5;
        const d = Math.hypot(dx, dy) / rad;
        if (d < 1) H[y * N + x] -= depth * (1 - d * d) * (1 - d * d);
      }
    }
    let lo = Infinity, hi = -Infinity;
    for (const h of H) { lo = Math.min(lo, h); hi = Math.max(hi, h); }
    for (let i = 0; i < H.length; i++) H[i] = (H[i] - lo) / (hi - lo || 1);
  } else if (type === "pierre") {
    const n = fbm(5, 4, seed), w = worley(5, seed + 7);
    set((u, v) => { const [d1, d2] = w(u, v); const crack = Math.min(1, (d2 - d1) * 4); return 0.65 * n(u, v) + 0.35 * crack; });
  } else if (type === "cuir") {
    const w = worley(14, seed), n = fbm(3, 8, seed + 3);
    set((u, v) => { const [d1, d2] = w(u, v); return Math.min(1, (d2 - d1) * 2.2) * 0.8 + n(u, v) * 0.2; });
  } else if (type === "stries") {
    // anneaux le long de la longueur (u), irréguliers
    const n = valueNoise(8, seed);
    set((u, v) => 0.5 + 0.5 * Math.sin((u * 18 + n(u, v) * 0.8) * Math.PI * 2));
  } else if (type === "meches") {
    // fibres orientées le long de u
    const n = fbm(4, 4, seed);
    set((u, v) => { const s = Math.sin((v * 40 + n(u * 0.25, v) * 6) * Math.PI); return 0.5 + 0.5 * s * s * Math.sign(s); });
  } else if (type === "tissu") {
    set((u, v) => {
      const a = Math.sin(u * Math.PI * 2 * 16), b = Math.sin(v * Math.PI * 2 * 16);
      const over = (Math.floor(u * 16) + Math.floor(v * 16)) % 2 ? a : b;
      return 0.5 + 0.5 * Math.abs(over) * (0.7 + 0.3 * Math.abs(a * b));
    });
  } else if (type === "gravures") {
    // arabesques : spirales gravées (en creux), dessinées puis raccordées sur 3×3 copies
    const c = document.createElement("canvas");
    c.width = c.height = N;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.fillStyle = "#fff";
    g.fillRect(0, 0, N, N);
    g.strokeStyle = "#000";
    g.lineCap = "round";
    g.lineWidth = N * 0.018;
    const r = rng(seed);
    const curls = Array.from({ length: 7 }, () => ({ x: r() * N, y: r() * N, s: N * (0.07 + r() * 0.07), dir: r() > 0.5 ? 1 : -1, a0: r() * 6.28 }));
    for (const oy of [-N, 0, N]) for (const ox of [-N, 0, N]) {
      for (const cl of curls) {
        g.beginPath();
        for (let t = 0; t <= 1; t += 0.01) {
          const a = cl.a0 + cl.dir * t * Math.PI * 3.2, rad = cl.s * (1 - t * 0.85);
          const px = cl.x + ox + Math.cos(a) * rad, py = cl.y + oy + Math.sin(a) * rad;
          t === 0 ? g.moveTo(px, py) : g.lineTo(px, py);
        }
        // queue de la volute qui s'échappe
        g.quadraticCurveTo(cl.x + ox + cl.s * 1.6 * cl.dir, cl.y + oy - cl.s, cl.x + ox + cl.s * 2.2 * cl.dir, cl.y + oy + cl.s * 0.4);
        g.stroke();
      }
    }
    const blur = document.createElement("canvas");
    blur.width = blur.height = N;
    const b = blur.getContext("2d", { willReadFrequently: true });
    b.filter = "blur(1.5px)";
    for (const oy of [-N, 0, N]) for (const ox of [-N, 0, N]) b.drawImage(c, ox, oy);
    const d = b.getImageData(0, 0, N, N).data;
    for (let i = 0; i < N * N; i++) H[i] = d[i * 4] / 255;
  }
  return H;
}

// ------------------------------------------------------------- textures three.js
const cache = new Map();

function canvasTexture(fill, colorSpace) {
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d");
  const img = g.createImageData(N, N);
  fill(img.data);
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = colorSpace;
  t.anisotropy = 8;
  return t;
}

/**
 * Textures d'un type donné : { normal, detail, roughness }.
 * `dirt` (0..1) assombrit les creux dans la carte de détail.
 */
export function proceduralTextures(type, dirt = 0.5) {
  if (!TEXTURES[type] || type === "aucune") return null;
  const key = `${type}|${dirt.toFixed(2)}`;
  if (cache.has(key)) return cache.get(key);
  const H = heightField(type);
  const h = (x, y) => H[((y + N) % N) * N + ((x + N) % N)];
  const normal = canvasTexture((d) => {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = h(x + 1, y) - h(x - 1, y), dy = h(x, y + 1) - h(x, y - 1);
      const nx = -dx * 4, ny = dy * 4, l = Math.hypot(nx, ny, 1), i = (y * N + x) * 4;
      d[i] = (nx / l * 0.5 + 0.5) * 255; d[i + 1] = (ny / l * 0.5 + 0.5) * 255; d[i + 2] = (1 / l * 0.5 + 0.5) * 255; d[i + 3] = 255;
    }
  }, THREE.NoColorSpace);
  const detail = canvasTexture((d) => {
    for (let i = 0; i < N * N; i++) {
      const v = 255 * (1 - dirt * 0.75 * Math.pow(1 - H[i], 1.5));
      d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255;
    }
  }, THREE.SRGBColorSpace);
  const roughness = canvasTexture((d) => {
    for (let i = 0; i < N * N; i++) {
      const v = 255 * (0.55 + 0.45 * (1 - H[i])); // creux plus mats (multiplié par la rugosité du matériau)
      d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255;
    }
  }, THREE.NoColorSpace);
  const set = { normal, detail, roughness };
  cache.set(key, set);
  return set;
}

/** Aperçu 2D d'une texture (pour les vignettes de l'éditeur). */
export function previewURL(type) {
  const set = proceduralTextures(type, 0.6);
  return set ? set.detail.image.toDataURL() : "";
}
