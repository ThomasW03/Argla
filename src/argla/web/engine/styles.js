// Styles de rendu des sprites : « anime » (aplats + contours) et « pixel » (basse résolution,
// palette réduite, contour d'un pixel). Les deux partent du même modèle 3D et des mêmes poses.
//
// Contours : on rend aussi la profondeur et les normales du modèle ; un trait est posé là où la
// profondeur saute (un bras devant le torse) ou où l'orientation de la surface casse (pli, arête),
// plus un liseré autour de la silhouette.

import * as THREE from "three";
import { patchMaterial } from "./materials/paint.js";

export const STYLES = {
  "3d": { label: "Rendu 3D" },
  realiste: { label: "Réaliste (rendu studio, finition IA en option)" },
  anime: { label: "Anime (aplats et contours)" },
  pixel: { label: "Pixel art" },
};

// ------------------------------------------------------------- matériaux « toon »
function gradientMap(tones) {
  const data = new Uint8Array(tones);
  for (let i = 0; i < tones; i++) data[i] = Math.round(70 + (185 * i) / Math.max(1, tones - 1));
  const t = new THREE.DataTexture(data, tones, 1, THREE.RedFormat);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}

/** Remplace les matériaux par des matériaux à aplats ; renvoie une fonction qui remet les originaux. */
export function toonify(object, tones = 3) {
  const grad = gradientMap(tones);
  const saved = [];
  const made = new Map();
  object.traverse((m) => {
    if (!m.isMesh) return;
    saved.push([m, m.material]);
    const conv = (mat) => {
      if (made.has(mat)) return made.get(mat);
      const orig = mat.userData.argla_orig || {};
      const t = new THREE.MeshToonMaterial({
        name: mat.name,
        color: mat.color ? mat.color.clone() : new THREE.Color(1, 1, 1),
        map: orig.map ?? (mat.map && !mat.userData.argla_owned ? mat.map : null), // vraie texture peinte, pas les détails procéduraux
        vertexColors: mat.vertexColors,
        gradientMap: grad,
        emissive: mat.emissive ? mat.emissive.clone() : new THREE.Color(0),
        emissiveIntensity: mat.emissiveIntensity ?? 0,
        side: mat.side,
        alphaTest: mat.alphaTest,
        transparent: mat.transparent,
      });
      if (mat.userData.argla_paint) patchMaterial(t); // la peinture reste visible
      made.set(mat, t);
      return t;
    };
    m.material = Array.isArray(m.material) ? m.material.map(conv) : conv(m.material);
  });
  return () => { for (const [m, mat] of saved) m.material = mat; };
}

// ------------------------------------------------------------- matériaux physiques (« réaliste »)
// Indices de matière tirés du nom de la partie : la peau diffuse un peu la lumière (reflet doux
// rosé), les tissus ont un velouté sur les bords, les cheveux un reflet soyeux.
const MATTER = [
  [/peau|lèvre|visage/i, { roughness: 0.55, sheen: 0.35, sheenRoughness: 0.6, sheenColor: "#ff9f8a", clearcoat: 0.05 }],
  [/haut|bas|robe|manteau|tissu|vêtement|sangle|cuir/i, { roughness: 0.9, sheen: 0.35, sheenRoughness: 0.8, sheenColor: "tint" }],
  [/cheveu|crinière|poil/i, { roughness: 0.5, sheen: 0.4, sheenRoughness: 0.4, sheenColor: "tint" }],
  [/yeux|blanc des yeux|gemme/i, { roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.05 }],
  [/chaussure/i, { roughness: 0.4, clearcoat: 0.4, clearcoatRoughness: 0.3 }],
];

/** Passe les matériaux en physiques (MeshPhysicalMaterial) ; renvoie une fonction de remise à l'état initial. */
export function physicalize(object) {
  const saved = [];
  const made = new Map();
  object.traverse((m) => {
    if (!m.isMesh) return;
    saved.push([m, m.material]);
    const conv = (mat) => {
      // déjà physique (humain réaliste : peau, cornée vitrée, cheveux) : réglé avec soin, on garde
      if (made.has(mat) || !mat.isMeshStandardMaterial || mat.isMeshPhysicalMaterial) return made.get(mat) || mat;
      const p = new THREE.MeshPhysicalMaterial();
      THREE.MeshStandardMaterial.prototype.copy.call(p, mat); // garde couleur, textures, peinture…
      p.defines = { STANDARD: "", PHYSICAL: "" }; // la copie « standard » a effacé l'indicateur physique
      p.onBeforeCompile = mat.onBeforeCompile;
      p.customProgramCacheKey = mat.customProgramCacheKey;
      const hint = MATTER.find(([re]) => re.test(mat.name || ""));
      if (hint && mat.metalness < 0.5) {
        const { sheenColor, ...rest } = hint[1];
        Object.assign(p, rest);
        // « tint » : reflet de la couleur de la matière, à peine éclairci (un tissu violet reste violet)
        if (sheenColor) p.sheenColor = sheenColor === "tint" ? p.color.clone().lerp(new THREE.Color(1, 1, 1), 0.25) : new THREE.Color(sheenColor);
      }
      made.set(mat, p);
      return p;
    };
    m.material = Array.isArray(m.material) ? m.material.map(conv) : conv(m.material);
  });
  return () => { for (const [m, mat] of saved) m.material = mat; };
}

// ------------------------------------------------------------- lecture des passes
export function readPixels(renderer) {
  const c = renderer.domElement;
  const tmp = document.createElement("canvas");
  tmp.width = c.width; tmp.height = c.height;
  const g = tmp.getContext("2d", { willReadFrequently: true });
  g.drawImage(c, 0, 0);
  return g.getImageData(0, 0, c.width, c.height);
}

/** Rend la scène avec un matériau de remplacement (profondeur, normales) et lit le résultat. */
export function renderPass(renderer, scene, camera, material) {
  const prevOverride = scene.overrideMaterial, prevTone = renderer.toneMapping;
  scene.overrideMaterial = material;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.render(scene, camera);
  const img = readPixels(renderer);
  scene.overrideMaterial = prevOverride;
  renderer.toneMapping = prevTone;
  return img;
}

// ------------------------------------------------------------- contours
/**
 * Pixels de trait : ruptures de profondeur, cassures de normales (intérieur), et liseré extérieur
 * de la silhouette. Renvoie un Uint8Array (1 = trait) de la taille de l'image.
 */
export function edgeMask(color, depth, normal, { thickness = 2, inner = true, depthStep = 0.045, angle = 0.5 } = {}) {
  const w = color.width, h = color.height, A = color.data, D = depth.data, N = normal.data;
  const inside = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) inside[i] = A[i * 4 + 3] > 127 ? 1 : 0;
  const edge = new Uint8Array(w * h);
  if (inner) {
    const nrm = (i) => [N[i * 4] / 127.5 - 1, N[i * 4 + 1] / 127.5 - 1, N[i * 4 + 2] / 127.5 - 1];
    for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
      const i = y * w + x;
      if (!inside[i]) continue;
      for (const j of [i + 1, i + w]) {
        if (!inside[j]) continue;
        const dd = Math.abs(D[i * 4] - D[j * 4]) / 255;
        const a = nrm(i), b = nrm(j);
        const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        if (dd > depthStep || dot < angle) { edge[dd > depthStep && D[i * 4] < D[j * 4] ? i : j] = 1; }
      }
    }
  }
  // liseré extérieur : pixels hors silhouette au contact de celle-ci
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (inside[i]) continue;
    if ((x > 0 && inside[i - 1]) || (x < w - 1 && inside[i + 1]) || (y > 0 && inside[i - w]) || (y < h - 1 && inside[i + w])) edge[i] = 2;
  }
  // épaississement
  let cur = edge;
  for (let k = 1; k < thickness; k++) {
    const nxt = cur.slice();
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (cur[i]) continue;
      const v = cur[i - 1] || cur[i + 1] || cur[i - w] || cur[i + w];
      if (v) nxt[i] = v;
    }
    cur = nxt;
  }
  return cur;
}

/** Pose les traits sur l'image : ombre du ton voisin (`selective`) ou couleur fixe. */
export function inkLines(img, mask, { color = [24, 18, 28], selective = false } = {}) {
  const w = img.width, h = img.height, d = img.data;
  const src = new Uint8ClampedArray(d);
  for (let i = 0; i < w * h; i++) {
    if (!mask[i]) continue;
    let c = color;
    if (selective) {
      // couleur du pixel intérieur le plus proche, fortement assombrie
      for (const j of [i, i - 1, i + 1, i - w, i + w]) {
        if (j >= 0 && j < w * h && src[j * 4 + 3] > 127) { c = [src[j * 4] * 0.3, src[j * 4 + 1] * 0.3, src[j * 4 + 2] * 0.35]; break; }
      }
    }
    d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255;
  }
  return img;
}

// ------------------------------------------------------------- pixel art
/** Palette réduite (k-means sur les pixels opaques), alpha tout ou rien. */
export function quantize(img, k = 16, seed = 7) {
  const d = img.data, n = img.width * img.height;
  const px = [];
  for (let i = 0; i < n; i++) if (d[i * 4 + 3] > 127) px.push(i);
  if (!px.length) return img;
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const sample = px.length > 6000 ? Array.from({ length: 6000 }, () => px[Math.floor(rnd() * px.length)]) : px;
  let centers = Array.from({ length: Math.min(k, sample.length) }, () => { const i = sample[Math.floor(rnd() * sample.length)]; return [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]; });
  const nearest = (r, g, b) => {
    let best = 0, bd = Infinity;
    for (let c = 0; c < centers.length; c++) {
      const e = (r - centers[c][0]) ** 2 + (g - centers[c][1]) ** 2 + (b - centers[c][2]) ** 2;
      if (e < bd) { bd = e; best = c; }
    }
    return best;
  };
  for (let it = 0; it < 10; it++) {
    const acc = centers.map(() => [0, 0, 0, 0]);
    for (const i of sample) { const c = nearest(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]); acc[c][0] += d[i * 4]; acc[c][1] += d[i * 4 + 1]; acc[c][2] += d[i * 4 + 2]; acc[c][3]++; }
    centers = acc.map((a, c) => (a[3] ? [a[0] / a[3], a[1] / a[3], a[2] / a[3]] : centers[c]));
  }
  for (let i = 0; i < n; i++) {
    if (d[i * 4 + 3] <= 127) { d[i * 4 + 3] = 0; continue; }
    const c = centers[nearest(d[i * 4], d[i * 4 + 1], d[i * 4 + 2])];
    d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255;
  }
  return img;
}

/** Agrandit sans lissage (gros pixels nets) ; renvoie un canvas. */
export function upscale(img, factor) {
  const small = document.createElement("canvas");
  small.width = img.width; small.height = img.height;
  small.getContext("2d").putImageData(img, 0, 0);
  const big = document.createElement("canvas");
  big.width = img.width * factor; big.height = img.height * factor;
  const g = big.getContext("2d");
  g.imageSmoothingEnabled = false;
  g.drawImage(small, 0, 0, big.width, big.height);
  return big;
}

export function imageToCanvas(img) {
  const c = document.createElement("canvas");
  c.width = img.width; c.height = img.height;
  c.getContext("2d").putImageData(img, 0, 0);
  return c;
}
