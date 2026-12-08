// Garde-robe des humains réalistes : motifs de tissu (dessinés en code ou images importées),
// matières (coton, laine, soie, cuir, métal…) et coordonnées de texture « tubulaires » pour les
// vêtements tirés du corps (un tube par membre : les rayures suivent bras et jambes).
// Les motifs sont de vraies textures (canvas) : ils partent dans le .glb et donc partout
// (scènes 3D, sprites, Blender).

import * as THREE from "three";

export const PATTERNS = {
  uni: "Uni", rayures: "Rayures verticales", rayures_h: "Rayures horizontales", fines: "Fines rayures",
  carreaux: "Carreaux", vichy: "Vichy", ecossais: "Écossais", pois: "Pois", chevrons: "Chevrons",
  losanges: "Losanges", jean: "Toile de jean", tricot: "Tricot", camouflage: "Camouflage", fleurs: "Fleurs",
};

/** Matières : réglages physiques (sheenColor prémultiplié à l'export, voir fabricMaterial). */
export const FABRICS = {
  coton: { label: "Coton", roughness: 0.85, sheen: 0.35, sheenRoughness: 0.8 },
  laine: { label: "Laine", roughness: 0.95, sheen: 0.7, sheenRoughness: 0.9 },
  soie: { label: "Soie / satin", roughness: 0.32, sheen: 1, sheenRoughness: 0.3, specularIntensity: 0.6 },
  velours: { label: "Velours", roughness: 0.9, sheen: 1, sheenRoughness: 0.45 },
  jean: { label: "Jean", roughness: 0.92, sheen: 0.2, sheenRoughness: 0.9 },
  cuir: { label: "Cuir", roughness: 0.4, specularIntensity: 0.7, clearcoat: 0.25, clearcoatRoughness: 0.5 },
  synthetique: { label: "Synthétique", roughness: 0.5, specularIntensity: 0.5 },
  plastique: { label: "Plastique", roughness: 0.3, specularIntensity: 0.6 },
  metal: { label: "Métal", roughness: 0.32, metalness: 1 },
  or: { label: "Métal doré", roughness: 0.25, metalness: 1, tint: "#d4a640" },
  verre: { label: "Verre", roughness: 0.05, transmission: 1, ior: 1.5, thickness: 0.002 },
};

const SIZE = 256;
const cache = new Map();

/** Petit générateur pseudo-aléatoire déterministe (même motif à chaque construction). */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/**
 * Texture du motif `pattern` en couleurs `c1` (fond) et `c2` (dessin), répétable. Pour une image
 * importée (`image` : élément Image chargé), elle est utilisée telle quelle (teinte par la couleur).
 */
export function patternTexture(pattern, c1, c2, image = null) {
  const key = image ? `img:${image.src}` : `${pattern}|${c1}|${c2}`;
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement("canvas");
  c.width = c.height = SIZE;
  const g = c.getContext("2d");
  const A = new THREE.Color(c1).getStyle(), B = new THREE.Color(c2).getStyle();
  const mid = new THREE.Color(c1).lerp(new THREE.Color(c2), 0.5).getStyle();
  const dark = new THREE.Color(c1).multiplyScalar(0.7).getStyle();
  if (image) g.drawImage(image, 0, 0, SIZE, SIZE);
  else {
    g.fillStyle = A; g.fillRect(0, 0, SIZE, SIZE);
    g.fillStyle = B;
    const r = rng(7);
    switch (pattern) {
      case "rayures": for (let x = 0; x < SIZE; x += 64) g.fillRect(x, 0, 32, SIZE); break;
      case "rayures_h": for (let y = 0; y < SIZE; y += 64) g.fillRect(0, y, SIZE, 32); break;
      case "fines": for (let x = 0; x < SIZE; x += 32) g.fillRect(x, 0, 5, SIZE); break;
      case "carreaux": for (let y = 0; y < SIZE; y += 128) for (let x = 0; x < SIZE; x += 128) { g.fillRect(x, y, 64, 64); g.fillRect(x + 64, y + 64, 64, 64); } break;
      case "vichy":
        g.globalAlpha = 0.55;
        for (let x = 0; x < SIZE; x += 64) g.fillRect(x, 0, 32, SIZE);
        for (let y = 0; y < SIZE; y += 64) g.fillRect(0, y, SIZE, 32);
        g.globalAlpha = 1; break;
      case "ecossais":
        g.globalAlpha = 0.6;
        for (const [o, w] of [[0, 48], [96, 12], [160, 48], [224, 6]]) { g.fillRect(o, 0, w, SIZE); g.fillRect(0, o, SIZE, w); }
        g.fillStyle = dark; g.globalAlpha = 0.5;
        for (const o of [70, 200]) { g.fillRect(o, 0, 4, SIZE); g.fillRect(0, o, SIZE, 4); }
        g.globalAlpha = 1; break;
      case "pois": for (let y = 0; y < SIZE; y += 64) for (let x = 0; x < SIZE; x += 64) { g.beginPath(); g.arc(x + 32 + (y / 64 % 2) * 32 - 16, y + 32, 11, 0, 7); g.fill(); } break;
      case "chevrons":
        g.lineWidth = 14; g.strokeStyle = B;
        for (let y = -64; y < SIZE + 64; y += 48) { g.beginPath(); for (let x = 0; x <= SIZE; x += 64) { g.lineTo(x, y); g.lineTo(x + 32, y + 24); } g.stroke(); }
        break;
      case "losanges":
        for (let y = 0; y < SIZE; y += 64) for (let x = 0; x < SIZE; x += 64) { g.beginPath(); g.moveTo(x + 32, y + 4); g.lineTo(x + 60, y + 32); g.lineTo(x + 32, y + 60); g.lineTo(x + 4, y + 32); g.fill(); }
        break;
      case "jean": {
        // sergé : diagonales fines claires sur fond, fils irréguliers
        g.strokeStyle = new THREE.Color(c1).lerp(new THREE.Color("#ffffff"), 0.35).getStyle();
        g.lineWidth = 1.2; g.globalAlpha = 0.5;
        for (let k = -SIZE; k < SIZE; k += 4) { g.beginPath(); g.moveTo(k, SIZE); g.lineTo(k + SIZE, 0); g.stroke(); }
        g.globalAlpha = 0.15; g.fillStyle = "#ffffff";
        for (let i = 0; i < 900; i++) g.fillRect(r() * SIZE, r() * SIZE, 1 + r() * 6, 1);
        g.globalAlpha = 1; break;
      }
      case "tricot":
        g.strokeStyle = dark; g.lineWidth = 3;
        for (let y = 0; y < SIZE; y += 16) for (let x = 0; x < SIZE; x += 16) { g.beginPath(); g.moveTo(x + 1, y + 2); g.lineTo(x + 8, y + 14); g.lineTo(x + 15, y + 2); g.stroke(); }
        break;
      case "camouflage":
        for (const [col, n] of [[mid, 26], [B, 22], [dark, 18]]) {
          g.fillStyle = col;
          for (let i = 0; i < n; i++) {
            const x = r() * SIZE, y = r() * SIZE, rad = 14 + r() * 26;
            for (const [dx, dy] of [[0, 0], [SIZE, 0], [-SIZE, 0], [0, SIZE], [0, -SIZE]]) { g.beginPath(); g.ellipse(x + dx, y + dy, rad, rad * (0.5 + r() * 0.6), r() * 3, 0, 7); g.fill(); }
          }
        }
        break;
      case "fleurs":
        for (let i = 0; i < 14; i++) {
          const x = r() * SIZE, y = r() * SIZE;
          for (let p = 0; p < 5; p++) { const a = (p / 5) * Math.PI * 2; g.beginPath(); g.arc(x + Math.cos(a) * 7, y + Math.sin(a) * 7, 6, 0, 7); g.fill(); }
          g.fillStyle = mid; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill(); g.fillStyle = B;
        }
        break;
      default: break;
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  cache.set(key, tex);
  return tex;
}

/**
 * Matériau d'un vêtement : couleur, motif, matière. `image` : motif importé (élément Image).
 * La force du « sheen » est portée par sa couleur (glTF ne garde que la couleur).
 */
export function fabricMaterial(name, { color = "#808080", color2 = "#ffffff", pattern = "uni", fabric = "coton", image = null } = {}, extra = {}) {
  const f = FABRICS[fabric] || FABRICS.coton;
  const { label, tint, sheen = 0, ...phys } = f;
  const base = new THREE.Color(tint && fabric === "or" && color === "#808080" ? tint : color);
  const textured = image || (pattern && pattern !== "uni");
  const m = new THREE.MeshPhysicalMaterial({
    color: textured ? 0xffffff : base, roughness: 0.8, metalness: 0, ...phys, side: THREE.FrontSide, ...extra,
  });
  if (textured) m.map = patternTexture(pattern, base.getStyle(), new THREE.Color(color2).getStyle(), image);
  if (image) m.color = base.clone().lerp(new THREE.Color(1, 1, 1), 0.5); // image importée : légère teinte
  if (sheen) { m.sheen = 1; m.sheenColor = (textured ? new THREE.Color(1, 1, 1) : base.clone()).multiplyScalar(sheen * 0.5); m.sheenRoughness = f.sheenRoughness ?? 0.8; }
  if (f.transmission) { m.transparent = false; m.color = new THREE.Color(color).lerp(new THREE.Color(1, 1, 1), 0.7); }
  m.name = name;
  return m;
}

/**
 * Coordonnées de texture d'une coque de vêtement : pour chaque sommet, un tube autour de l'os
 * qui le porte (axe = segment os -> os enfant), u = angle × rayon (mètres), v = position le long
 * de l'axe. `axisOf(i)` renvoie { a: Vector3, b: Vector3 } (segment) pour le sommet i. Les
 * triangles à cheval sur la couture (dos) sont dédoublés pour ne pas étirer le motif.
 * Renvoie une géométrie non indexée avec « uv » ; `tile` = taille d'un motif en mètres.
 */
export function tubeUV(geo, axisOf, tile = 0.14, R = 0.12) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  const P = g.attributes.position, n = P.count, uv = new Float32Array(n * 2);
  const src = geo.index ? geo.index.array : null;
  const p = new THREE.Vector3(), q = new THREE.Vector3(), d = new THREE.Vector3(), side = new THREE.Vector3(), fwd = new THREE.Vector3();
  const circ = (2 * Math.PI * R) / tile;
  for (let k = 0; k < n; k++) {
    const vi = src ? src[k] : k;
    const { a, b } = axisOf(vi);
    p.fromBufferAttribute(P, k);
    d.copy(b).sub(a);
    const len = d.length() || 1;
    d.divideScalar(len);
    const t = THREE.MathUtils.clamp(p.clone().sub(a).dot(d), -0.5, len + 0.5);
    q.copy(a).addScaledVector(d, t);
    // repère : « avant » = +z projeté perpendiculairement à l'axe (couture dans le dos)
    fwd.set(0, 0, 1).addScaledVector(d, -d.z);
    if (fwd.lengthSq() < 1e-4) fwd.set(0, 1, 0).addScaledVector(d, -d.y);
    fwd.normalize();
    side.crossVectors(d, fwd);
    const r = p.clone().sub(q);
    const ang = Math.atan2(r.dot(side), r.dot(fwd)); // 0 devant, ±π dans le dos
    uv[k * 2] = (ang / (2 * Math.PI)) * circ;
    uv[k * 2 + 1] = -(t + a.y) / tile; // continuité entre membres à peu près
  }
  // couture : un triangle dont les u s'écartent de plus d'un demi-tour est recousu
  for (let k = 0; k < n; k += 3) {
    const us = [uv[k * 2], uv[k * 2 + 2], uv[k * 2 + 4]];
    if (Math.max(...us) - Math.min(...us) > circ / 2) for (let j = 0; j < 3; j++) if (us[j] < 0) uv[(k + j) * 2] += circ;
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return g;
}

/** Géométrie rigide attachée à un os (poids 1 sur `boneIndex`). */
export function rigid(geo, boneIndex) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const n = g.attributes.position.count;
  g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Uint16Array(n * 4).map((_, i) => (i % 4 === 0 ? boneIndex : 0)), 4));
  g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4));
  return g;
}
