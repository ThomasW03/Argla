// Humain réaliste à curseurs, à partir du corps de base MakeHuman (licence CC0).
//
// Le maillage de base est déformé par des « formes » (targets) pondérées selon les curseurs,
// exactement comme dans MakeHuman : sexe × âge × origine des traits, puis musculature × poids.
// Ensuite : squelette (mêmes noms d'os que les humains procéduraux, donc mêmes animations), peau
// qui se déforme (poids de MakeHuman regroupés sur nos 15 os), yeux, cils, cheveux et vêtements
// tirés des coques d'aide de MakeHuman (prévues pour ça). Le personnage est toujours habillé.

import * as THREE from "three";
import { humanClips } from "./human.js";
import { applySkinShading } from "../photoreal.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { PATTERNS, FABRICS, fabricMaterial, tubeUV, rigid } from "./wardrobe.js";
import { EXPRESSIONS, morphName } from "./expressions.js";

const DATA_URL = "/files/vendor/makehuman/mh.json";
let DATA = null;

const FILES = "/files/vendor/makehuman/";
const TEXTURES = new Map(); // url -> THREE.Texture chargée

/**
 * Charge les données MakeHuman (une fois) et les textures des vêtements choisis (`options`),
 * pour que l'export .glb les contienne. Erreur claire si rien n'a été téléchargé.
 */
export async function prepareRealHuman(options = {}) {
  if (!DATA) {
    const res = await fetch(DATA_URL);
    if (!res.ok) throw new Error("Corps réaliste non installé : lancez « uv run argla makehuman » (téléchargement MakeHuman, CC0).");
    DATA = await res.json();
  }
  const o = { ...REAL_DEFAULTS, ...options };
  const loader = new THREE.TextureLoader();
  const D = DATA, style = LEGACY_HAIR[o.hairStyle] || o.hairStyle;
  const items = [D.clothes?.[o.outfit], D.clothes?.[o.shoes3d], D.hair?.[style], D.brows?.[o.brows], D.lashes?.[o.lashes]];
  const urls = items.flatMap((c) => Object.values(c?.textures || {}));
  const eye = nearestEyeTexture(o.eyes), skin = o.skinMode !== "unie" ? D.skins?.[skinKey(o, D.skins || {})] : null;
  if (eye) urls.push(eye);
  if (skin) urls.push(skin);
  await prepareImports(o);
  await Promise.all(urls.filter((u) => !TEXTURES.has(u)).map(async (u) => {
    const tex = await loader.loadAsync(FILES + u);
    tex.colorSpace = u.includes("_normal") ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    if (/^(hair|eyebrows|eyelashes)\//.test(u) && !u.includes("_normal")) tex.image = hairGrey(tex.image);
    TEXTURES.set(u, tex);
    TEX_AVG.set(u, averageColor(tex.image));
  }));
  return DATA;
}

const TEX_AVG = new Map(); // url -> couleur moyenne (pixels opaques, linéaire)

// éléments importés par l'utilisateur (bibliothèque) : motifs (images), accessoires (.glb),
// formes MakeHuman (.target) ; chargés une fois, par chemin dans data/
const IMAGES = new Map(), IMPORTS = new Map();
const imgPath = (pattern) => (typeof pattern === "string" && pattern.startsWith("img:") ? pattern.slice(4) : null);

/** Charge les éléments de bibliothèque utilisés par `o` (motifs, accessoires, formes). */
async function prepareImports(o) {
  const images = [o.topPattern, o.bottomPattern, ...(o.layers || []).map((l) => l.pattern)].map(imgPath).filter(Boolean);
  await Promise.all(images.filter((p) => !IMAGES.has(p)).map((p) => new Promise((res) => {
    const im = new Image();
    im.onload = () => { IMAGES.set(p, im); res(); };
    im.onerror = () => res(); // motif supprimé : vêtement uni
    im.src = `/files/${p}`;
  })));
  const glbs = (o.layers || []).filter((l) => l.type === "import" && l.file).map((l) => l.file);
  await Promise.all(glbs.filter((f) => !IMPORTS.has(f)).map(async (f) => {
    try { IMPORTS.set(f, await new GLTFLoader().loadAsync(`/files/${f}`)); } catch { /* fichier supprimé : ignoré */ }
  }));
  const ids = new Set(Object.keys(o.customTargets || {}));
  for (const e of Object.values(o.customExpressions || {})) for (const k of Object.keys(e.units || e)) if (k.startsWith("t:")) ids.add(k.slice(2));
  await Promise.all([...ids].filter((id) => !DATA.targets[`user:${id}`]).map(async (id) => {
    const res = await fetch(`/files/library/targets/${encodeURIComponent(id)}.target`);
    if (!res.ok) return;
    const i = [], d = [];
    for (const line of (await res.text()).split(/\r?\n/)) {
      const r = line.trim().split(/\s+/);
      if (r.length !== 4 || line.trim().startsWith("#")) continue;
      i.push(+r[0]); d.push(+r[1], +r[2], +r[3]);
    }
    DATA.targets[`user:${id}`] = { i, d };
  }));
}

/**
 * Texture de poils ramenée à sa seule luminance, étirée pour une moyenne mi-claire : la teinte
 * d'origine (souvent rousse) ne déteint plus, et la couleur choisie (noir à blond) est atteinte
 * exactement par `tintFor`, mèches claires et sombres comprises.
 */
function hairGrey(img) {
  const c = document.createElement("canvas");
  c.width = img.width; c.height = img.height;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const id = g.getImageData(0, 0, c.width, c.height), d = id.data;
  let sum = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) {
    const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    d[i] = l;
    if (d[i + 3] > 128) { sum += l; n++; }
  }
  const k = n ? 150 / Math.max(sum / n, 8) : 1;
  for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = Math.min(255, d[i] * k);
  g.putImageData(id, 0, 0);
  return c;
}

/** Couleur moyenne des pixels opaques d'une image (échantillonnée en 64 × 64). */
function averageColor(img) {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, 0, 64, 64);
  const d = g.getImageData(0, 0, 64, 64).data;
  let r = 0, gg = 0, b = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++; }
  return n ? new THREE.Color().setRGB(r / n / 255, gg / n / 255, b / n / 255, THREE.SRGBColorSpace) : new THREE.Color(1, 1, 1);
}

/** Couleur de matériau qui amène la moyenne de la texture `url` sur `target` (détails conservés). */
function tintFor(url, target) {
  const want = new THREE.Color(target), avg = TEX_AVG.get(url);
  if (!url || !avg) return want;
  const f = (w, a) => Math.min(4, w / Math.max(a, 0.02));
  return new THREE.Color(f(want.r, avg.r), f(want.g, avg.g), f(want.b, avg.b));
}

// iris MakeHuman : couleur approchée de chaque texture
const EYE_COLORS = {
  brown: "#5a3a22", brownlight: "#8a5a32", blue: "#4a74b0", bluegreen: "#4a8a88", deepblue: "#2a4a8a",
  green: "#4a7a3a", grey: "#7a8088", ice: "#a8c4d8", lightblue: "#7aa8d8",
};
function nearestEyeTexture(hex) {
  const tex = DATA?.eyes?.textures || {}, want = new THREE.Color(hex);
  let best = null, dist = Infinity;
  for (const [k, c] of Object.entries(EYE_COLORS)) {
    if (!tex[k]) continue;
    const col = new THREE.Color(c), d = (col.r - want.r) ** 2 + (col.g - want.g) ** 2 + (col.b - want.b) ** 2;
    if (d < dist) { dist = d; best = tex[k]; }
  }
  return best;
}

/** Peau MakeHuman la plus proche : âge (jeune / moyen / âgé), sexe, origine dominante. */
function skinKey(o, skins) {
  const age = o.age < 42 ? "young" : o.age < 62 ? "middleage" : "old";
  const sex = o.gender < 0.5 ? "female" : "male";
  let origins = [["african", o.originAfrica], ["asian", o.originAsia], ["caucasian", o.originEurope]].sort((a, b) => b[1] - a[1]);
  if (origins[0][1] - origins[2][1] < 0.1) {
    // origines mêlées : la couleur de peau choisie départage (foncée -> africaine, claire -> européenne)
    const c = new THREE.Color(o.skin), l = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    origins = l < 0.12 ? [["african"], ["asian"], ["caucasian"]] : l < 0.3 ? [["asian"], ["caucasian"], ["african"]] : [["caucasian"], ["asian"], ["african"]];
  }
  for (const [orig] of origins) if (skins[`${age}_${orig}_${sex}`]) return `${age}_${orig}_${sex}`;
  return Object.keys(skins)[0];
}

/** Texture d'un vêtement : déjà chargée par prepareRealHuman, sinon chargée en arrière-plan. */
function texture(url) {
  if (!TEXTURES.has(url)) {
    const tex = new THREE.TextureLoader().load(FILES + url);
    tex.colorSpace = url.includes("_normal") ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    TEXTURES.set(url, tex);
  }
  return TEXTURES.get(url);
}

// Vêtements MakeHuman (pack système, CC0) : tenues complètes et chaussures
const SUITS = {
  female_casualsuit01: "Femme — décontractée 1", female_casualsuit02: "Femme — décontractée 2",
  female_elegantsuit01: "Femme — robe élégante", female_sportsuit01: "Femme — sport",
  male_casualsuit01: "Homme — décontractée 1", male_casualsuit02: "Homme — décontractée 2",
  male_casualsuit03: "Homme — décontractée 3", male_casualsuit04: "Homme — décontractée 4",
  male_casualsuit05: "Homme — décontractée 5", male_casualsuit06: "Homme — décontractée 6",
  male_elegantsuit01: "Homme — costume", male_worksuit01: "Homme — tenue de travail",
};
// les cheveux sont la couche la plus extérieure : ils l'emportent sur les vêtements qu'ils touchent
const OUTER = { polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -15 };
const HAIRS = {
  short01: "Courte 1", short02: "Courte 2", short03: "Courte 3", short04: "Courte 4", bob01: "Carré 1", bob02: "Carré 2",
  long01: "Longue", ponytail01: "Queue de cheval", braid01: "Tresse", afro01: "Afro", rase: "Rasée",
};
const LEGACY_HAIR = { court: "short02", long: "long01", chignon: "ponytail01" }; // anciennes coiffures
const BROWS = { aucun: "Aucun", ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`eyebrow${String(i + 1).padStart(3, "0")}`, `Modèle ${i + 1}`])) };
const LASHES = { eyelashes01: "Modèle 1", eyelashes02: "Modèle 2", eyelashes03: "Modèle 3", eyelashes04: "Modèle 4" };
const SKIN_MODES = { naturel: "Texture naturelle (âge, sexe, origine)", teinte: "Texture teintée (couleur ci-dessous)", unie: "Couleur unie" };
const SHOES = { simple: "Simples (couleur)", shoes01: "Modèle 1", shoes02: "Modèle 2", shoes03: "Modèle 3", shoes04: "Modèle 4", shoes05: "Modèle 5", shoes06: "Modèle 6" };

// Curseurs du visage : valeur -1..1, côté négatif -> cibles « decr », côté positif -> « incr ».
const LR = (f) => [f("l"), f("r")];
export const FACE = [
  ["faceWidth", "Largeur du visage", ["head-scale-horiz-decr"], ["head-scale-horiz-incr"]],
  ["faceFull", "Joues creuses ↔ pleines", ["head-fat-decr"], ["head-fat-incr"]],
  ["cheekbones", "Pommettes", LR((s) => `${s}-cheek-bones-decr`), LR((s) => `${s}-cheek-bones-incr`)],
  ["eyeSize", "Taille des yeux", LR((s) => `${s}-eye-scale-decr`), LR((s) => `${s}-eye-scale-incr`)],
  ["eyeOpen", "Ouverture des yeux", LR((s) => `${s}-eye-height2-decr`), LR((s) => `${s}-eye-height2-incr`)],
  ["browHeight", "Sourcils bas ↔ hauts", ["eyebrows-trans-down"], ["eyebrows-trans-up"]],
  ["browAngle", "Angle des sourcils", ["eyebrows-angle-down"], ["eyebrows-angle-up"]],
  ["noseWidth", "Largeur du nez", ["nose-scale-horiz-decr"], ["nose-scale-horiz-incr"]],
  ["noseLength", "Longueur du nez", ["nose-scale-vert-decr"], ["nose-scale-vert-incr"]],
  ["noseHump", "Bosse du nez", ["nose-hump-decr"], ["nose-hump-incr"]],
  ["nosePoint", "Pointe du nez basse ↔ relevée", ["nose-point-down"], ["nose-point-up"]],
  ["mouthWidth", "Largeur de la bouche", ["mouth-scale-horiz-decr"], ["mouth-scale-horiz-incr"]],
  ["lipUpper", "Lèvre supérieure", ["mouth-upperlip-volume-decr"], ["mouth-upperlip-volume-incr"]],
  ["lipLower", "Lèvre inférieure", ["mouth-lowerlip-volume-decr"], ["mouth-lowerlip-volume-incr"]],
  ["mouthCorners", "Coins de la bouche bas ↔ hauts", ["mouth-angles-down"], ["mouth-angles-up"]],
  ["chinWidth", "Largeur du menton", ["chin-width-decr"], ["chin-width-incr"]],
  ["chinHeight", "Hauteur du menton", ["chin-height-decr"], ["chin-height-incr"]],
  ["chinForward", "Menton effacé ↔ marqué", ["chin-prominent-decr"], ["chin-prominent-incr"]],
  ["earSize", "Taille des oreilles", LR((s) => `${s}-ear-scale-decr`), LR((s) => `${s}-ear-scale-incr`)],
];
const HEAD_SHAPES = { aucune: "Neutre", ovale: "Ovale", ronde: "Ronde", carree: "Carrée", triangulaire: "Triangulaire" };
const HEAD_TARGET = { ovale: "head-oval", ronde: "head-round", carree: "head-square", triangulaire: "head-triangular" };

export const REAL_DEFAULTS = {
  height: 1.72, gender: 0.5, age: 30, muscle: 0.5, weight: 0.5,
  originAfrica: 0.34, originAsia: 0.33, originEurope: 0.33,
  skin: "#c99a7a", eyes: "#5a3a22", hair: "#3a2a1e", hairStyle: "short02", brows: "eyebrow001", lashes: "eyelashes01", skinMode: "naturel",
  outfit: "tenue", top: "#5b6f8a", bottom: "#2f3440", shoes: "#2a1f18", shoes3d: "simple", tint: "#ffffff",
  headShape: "aucune", headShapeAmount: 0.6,
  topPattern: "uni", topColor2: "#ffffff", topFabric: "coton", bottomPattern: "uni", bottomColor2: "#ffffff", bottomFabric: "jean",
  patternScale: 0.14, layers: [], expression: "aucune", expressionAmount: 1, customExpressions: {}, customTargets: {},
  ...Object.fromEntries(FACE.map(([k]) => [k, 0])),
};

export const REAL_FIELDS = [
  { key: "gender", label: "Féminin ↔ Masculin", type: "range", min: 0, max: 1, step: 0.01 },
  { key: "age", label: "Âge", type: "range", min: 25, max: 90, step: 1, unit: "ans" },
  { key: "muscle", label: "Musculature", type: "range", min: 0, max: 1, step: 0.01 },
  { key: "weight", label: "Poids", type: "range", min: 0, max: 1, step: 0.01 },
  { key: "height", label: "Taille", type: "range", min: 1.45, max: 2.05, step: 0.01, unit: "m" },
  { key: "originAfrica", label: "Traits : Afrique", type: "range", min: 0, max: 1, step: 0.01 },
  { key: "originAsia", label: "Traits : Asie", type: "range", min: 0, max: 1, step: 0.01 },
  { key: "originEurope", label: "Traits : Europe", type: "range", min: 0, max: 1, step: 0.01 },
  { type: "heading", label: "Visage" },
  { key: "headShape", label: "Forme de la tête", type: "select", options: HEAD_SHAPES },
  { key: "headShapeAmount", label: "Intensité de la forme", type: "range", min: 0, max: 1, step: 0.05 },
  ...FACE.map(([key, label]) => ({ key, label, type: "range", min: -1, max: 1, step: 0.05 })),
  { type: "heading", label: "Couleurs et tenue" },
  { key: "skinMode", label: "Peau", type: "select", options: SKIN_MODES },
  { key: "skin", label: "Couleur de peau", type: "color", swatches: ["#f3d5c0", "#e2b896", "#c99a7a", "#a0704f", "#7a4f35", "#4e3122"] },
  { key: "eyes", label: "Yeux", type: "color" },
  { key: "hairStyle", label: "Coiffure", type: "select", options: HAIRS },
  { key: "hair", label: "Cheveux", type: "color", swatches: ["#0e0b0a", "#2b1d14", "#4a3020", "#7a5534", "#a8834f", "#d9be8a", "#8c3b1e", "#9a9a9a"] },
  { key: "brows", label: "Sourcils", type: "select", options: BROWS },
  { key: "lashes", label: "Cils", type: "select", options: LASHES },
  { key: "outfit", label: "Tenue", type: "select", options: { tenue: "Simple : haut et pantalon", jupe: "Simple : haut et jupe", robe: "Simple : robe", ...SUITS } },
  { key: "tint", label: "Teinte (tenues MakeHuman)", type: "color" },
  { key: "top", label: "Haut (tenues simples)", type: "color" },
  { key: "topPattern", label: "Motif du haut", type: "select", options: PATTERNS },
  { key: "topColor2", label: "2ᵉ couleur du haut (motif)", type: "color" },
  { key: "topFabric", label: "Matière du haut", type: "select", options: Object.fromEntries(Object.entries(FABRICS).map(([k, f]) => [k, f.label])) },
  { key: "bottom", label: "Bas (tenues simples)", type: "color" },
  { key: "bottomPattern", label: "Motif du bas", type: "select", options: PATTERNS },
  { key: "bottomColor2", label: "2ᵉ couleur du bas (motif)", type: "color" },
  { key: "bottomFabric", label: "Matière du bas", type: "select", options: Object.fromEntries(Object.entries(FABRICS).map(([k, f]) => [k, f.label])) },
  { key: "patternScale", label: "Taille des motifs", type: "range", min: 0.04, max: 0.4, step: 0.01, unit: "m" },
  { key: "shoes3d", label: "Chaussures", type: "select", options: SHOES },
  { key: "shoes", label: "Couleur (chaussures simples)", type: "color" },
];

// ------------------------------------------------------------- formes (macros MakeHuman)
/** Poids des trois niveaux min / moyen / max pour une valeur 0..1 (0,5 = moyen). */
function levels(v) {
  return v < 0.5 ? { min: (0.5 - v) / 0.5, average: v / 0.5, max: 0 } : { min: 0, average: (1 - v) / 0.5, max: (v - 0.5) / 0.5 };
}

function targetWeights(o) {
  const g = { female: 1 - o.gender, male: o.gender };
  const a = Math.min(1, Math.max(0, (o.age - 25) / 65)); // 25 ans -> « young », 90 ans -> « old »
  const age = { young: 1 - a, old: a };
  const sum = o.originAfrica + o.originAsia + o.originEurope || 1;
  const origin = { african: o.originAfrica / sum, asian: o.originAsia / sum, caucasian: o.originEurope / sum };
  const mu = levels(o.muscle), we = levels(o.weight);
  const w = {};
  for (const [gk, gw] of Object.entries(g)) for (const [ak, aw] of Object.entries(age)) {
    for (const [ok, ow] of Object.entries(origin)) w[`${ok}-${gk}-${ak}`] = gw * aw * ow;
    for (const [mk, mw] of Object.entries(mu)) for (const [wk, ww] of Object.entries(we)) w[`universal-${gk}-${ak}-${mk}muscle-${wk}weight`] = gw * aw * mw * ww;
  }
  // visage
  for (const [key, , neg, pos] of FACE) {
    const v = Math.max(-1, Math.min(1, +o[key] || 0));
    for (const name of v < 0 ? neg : pos) w[name] = Math.abs(v);
  }
  if (HEAD_TARGET[o.headShape]) w[HEAD_TARGET[o.headShape]] = +o.headShapeAmount;
  for (const [id, v] of Object.entries(o.customTargets || {})) w[`user:${id}`] = +v || 0;
  return w;
}

// ------------------------------------------------------------- squelette
// Os d'Argla -> articulation MakeHuman (groupe « joint-… » du maillage) et parent.
const RIG = {
  Hanches: ["pelvis", null], Torse: ["spine-3", "Hanches"], Tete: ["neck", "Torse"],
  BrasG: ["l-shoulder", "Torse"], AvantBrasG: ["l-elbow", "BrasG"], MainG: ["l-hand", "AvantBrasG"],
  BrasD: ["r-shoulder", "Torse"], AvantBrasD: ["r-elbow", "BrasD"], MainD: ["r-hand", "AvantBrasD"],
  CuisseG: ["l-upper-leg", "Hanches"], JambeG: ["l-knee", "CuisseG"], PiedG: ["l-ankle", "JambeG"],
  CuisseD: ["r-upper-leg", "Hanches"], JambeD: ["r-knee", "CuisseD"], PiedD: ["r-ankle", "JambeD"],
};
const BONE_NAMES = Object.keys(RIG);

/** Os MakeHuman (163) -> un de nos 15 os. */
function ourBone(mh) {
  const side = mh.endsWith(".L") ? "G" : mh.endsWith(".R") ? "D" : "";
  if (/^(upperarm)/.test(mh)) return `Bras${side}`;
  if (/^(lowerarm)/.test(mh)) return `AvantBras${side}`;
  if (/^(wrist|metacarpal|finger)/.test(mh)) return `Main${side}`;
  if (/^(upperleg)/.test(mh)) return `Cuisse${side}`;
  if (/^(lowerleg)/.test(mh)) return `Jambe${side}`;
  if (/^(foot|toe)/.test(mh)) return `Pied${side}`;
  if (/^(root|pelvis|spine05|spine04)/.test(mh)) return "Hanches";
  if (/^(spine0[123]|breast|clavicle|shoulder)/.test(mh)) return "Torse";
  return "Tete"; // cou, tête, mâchoire, yeux, visage
}

// ------------------------------------------------------------- construction
export function buildRealHuman(options = {}) {
  if (!DATA) throw new Error("Données MakeHuman non chargées (prepareRealHuman).");
  const o = { ...REAL_DEFAULTS, ...options };
  const D = DATA, n = D.vertexCount;

  // 1) formes
  const P = Float32Array.from(D.vertices);
  for (const [name, w] of Object.entries(targetWeights(o))) {
    const t = D.targets[name];
    if (!t || w < 1e-4) continue;
    for (let k = 0; k < t.i.length; k++) {
      const i = t.i[k] * 3;
      P[i] += w * t.d[k * 3]; P[i + 1] += w * t.d[k * 3 + 1]; P[i + 2] += w * t.d[k * 3 + 2];
    }
  }
  // 2) unités MakeHuman (décimètres) -> mètres, pieds au sol, mise à la taille voulue
  const centroid = (ids) => { const c = new THREE.Vector3(); for (const i of ids) c.add(new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2])); return c.divideScalar(ids.length); };
  const ground = centroid(D.joints.ground).y;
  let top = -Infinity;
  for (const i of D.triangles) top = Math.max(top, P[i * 3 + 1]);
  const s = o.height / (top - ground);
  for (let i = 0; i < n; i++) { P[i * 3] *= s; P[i * 3 + 1] = (P[i * 3 + 1] - ground) * s; P[i * 3 + 2] *= s; }

  // 3) squelette aux articulations
  const root = new THREE.Group();
  root.name = "humain-realiste";
  const body = new THREE.Group();
  root.add(body);
  const bones = {}, at = {};
  for (const [name, [joint, parent]] of Object.entries(RIG)) {
    at[name] = centroid(D.joints[joint]);
    const b = new THREE.Bone();
    b.name = name;
    b.position.copy(at[name]).sub(parent ? at[parent] : new THREE.Vector3());
    (parent ? bones[parent] : body).add(b);
    bones[name] = b;
  }
  body.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(BONE_NAMES.map((k) => bones[k]));

  // 4) poids de peau : poids MakeHuman regroupés sur nos os, 4 plus forts par sommet
  const acc = Array.from({ length: n }, () => new Map());
  for (const [mh, list] of Object.entries(D.weights)) {
    const b = BONE_NAMES.indexOf(ourBone(mh));
    for (const [i, w] of list) acc[i].set(b, (acc[i].get(b) || 0) + w);
  }
  const skinIndex = new Uint16Array(n * 4), skinWeight = new Float32Array(n * 4), dominant = new Int8Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const top4 = [...acc[i].entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = top4.reduce((t, [, w]) => t + w, 0) || 1;
    top4.forEach(([b, w], k) => { skinIndex[i * 4 + k] = b; skinWeight[i * 4 + k] = w / sum; });
    if (!top4.length) { skinIndex[i * 4] = 0; skinWeight[i * 4] = 1; }
    dominant[i] = top4.length ? top4[0][0] : 0;
  }
  const B = Object.fromEntries(BONE_NAMES.map((k, i) => [k, i]));
  const boneWeight = (i, b) => { let w = 0; for (let k = 0; k < 4; k++) if (skinIndex[i * 4 + k] === b) w += skinWeight[i * 4 + k]; return w; };

  // 5) maillages (tous partagent les sommets et les poids ; chacun prend ses triangles)
  const basePos = new THREE.BufferAttribute(P, 3);
  /**
   * Géométrie d'un sous-ensemble de triangles. Pour un vêtement (`offset` > 0), la coque est gonflée
   * puis floutée dans l'espace (`smooth` = rayon en cm) : elle ne suit plus les détails fins du corps, comme un tissu.
   * La peau qu'elle recouvre n'est pas dessinée (voir plus bas), donc rien ne peut dépasser.
   */
  const geoFor = (tris, offset = 0, smooth = 0, torsoPasses = 0) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", basePos.clone());
    g.setIndex(tris);
    g.computeVertexNormals();
    if (offset) {
      const p = g.attributes.position, nr = g.attributes.normal;
      const ids = [...new Set(tris)];
      const orig = new Map(ids.map((i) => [i, [p.getX(i), p.getY(i), p.getZ(i), nr.getX(i), nr.getY(i), nr.getZ(i)]]));
      // 1) gonfler la coque, 2) la flouter (le tissu ne suit pas les détails), bords fixes
      for (const i of ids) { const [x, y, z, nx, ny, nz] = orig.get(i); p.setXYZ(i, x + nx * offset, y + ny * offset, z + nz * offset); }
      if (smooth) {
        // flou spatial (rayon en centimètres) : moyenne pondérée des points voisins dans l'espace,
        // indépendante de la finesse du maillage -> les petits reliefs (< rayon) disparaissent
        const sigma = smooth / 100, cell = sigma * 2, inv = 1 / cell;
        // poids = aire autour du sommet : sinon les zones au maillage dense (détails anatomiques)
        // attirent leurs voisins et le relief réapparaît en pointe
        const area = new Map();
        for (let k = 0; k < tris.length; k += 3) {
          const [a, b, c] = [tris[k], tris[k + 1], tris[k + 2]];
          const ux = p.getX(b) - p.getX(a), uy = p.getY(b) - p.getY(a), uz = p.getZ(b) - p.getZ(a);
          const vx = p.getX(c) - p.getX(a), vy = p.getY(c) - p.getY(a), vz = p.getZ(c) - p.getZ(a);
          const s = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 6;
          for (const v of [a, b, c]) area.set(v, (area.get(v) || 0) + s);
        }
        const grid = new Map();
        const key = (x, y, z) => `${Math.floor(x * inv)},${Math.floor(y * inv)},${Math.floor(z * inv)}`;
        for (const i of ids) { const k = key(p.getX(i), p.getY(i), p.getZ(i)); (grid.get(k) || grid.set(k, []).get(k)).push(i); }
        // bords de la coque (arêtes d'un seul triangle) : ils restent en place, sinon le flou
        // rétracte l'ouverture (col, manches) et laisse voir un vide entre tissu et peau
        const edges = new Map();
        for (let k = 0; k < tris.length; k += 3) for (let e = 0; e < 3; e++) {
          const a = tris[k + e], b = tris[k + (e + 1) % 3], ek = a < b ? `${a},${b}` : `${b},${a}`;
          edges.set(ek, (edges.get(ek) || 0) + 1);
        }
        const rim = new Set();
        for (const [ek, n] of edges) if (n === 1) for (const v of ek.split(",")) rim.add(+v);
        const rimGrid = new Map();
        for (const i of rim) { const k = key(p.getX(i), p.getY(i), p.getZ(i)); (rimGrid.get(k) || rimGrid.set(k, []).get(k)).push(i); }
        for (let pass = 0; pass <= torsoPasses; pass++) {
        const next = new Map();
        for (const i of ids) {
          const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
          const cx = Math.floor(x * inv), cy = Math.floor(y * inv), cz = Math.floor(z * inv);
          let sx = 0, sy = 0, sz = 0, sw = 0;
          for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
            for (const j of grid.get(`${cx + a},${cy + b},${cz + c}`) || []) {
              const dx = p.getX(j) - x, dy = p.getY(j) - y, dz = p.getZ(j) - z;
              const w = area.get(j) * Math.exp(-(dx * dx + dy * dy + dz * dz) / (2 * sigma * sigma));
              sx += p.getX(j) * w; sy += p.getY(j) * w; sz += p.getZ(j) * w; sw += w;
            }
          }
          let near = cell;
          for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
            for (const j of rimGrid.get(`${cx + a},${cy + b},${cz + c}`) || []) {
              near = Math.min(near, Math.hypot(p.getX(j) - x, p.getY(j) - y, p.getZ(j) - z));
            }
          }
          const t = Math.min(1, near / cell);
          // passes supplémentaires : seulement sur le buste (les bras, fins, rétréciraient)
          const s = t * t * (3 - 2 * t) * (pass ? boneWeight(i, B.Torse) : 1);
          next.set(i, [x + (sx / sw - x) * s, y + (sy / sw - y) * s, z + (sz / sw - z) * s]);
        }
        for (const [i, v] of next) p.setXYZ(i, v[0], v[1], v[2]);
        }
        // ourlets : le bord suit les arêtes du maillage en zigzag ; on le lisse le long de lui-même
        const along = new Map();
        for (const [ek, n] of edges) if (n === 1) {
          const [a, b] = ek.split(",").map(Number);
          (along.get(a) || along.set(a, []).get(a)).push(b);
          (along.get(b) || along.set(b, []).get(b)).push(a);
        }
        for (let it = 0; it < 8; it++) {
          const moved = [];
          for (const [i, nb] of along) {
            let x = 0, y = 0, z = 0;
            for (const j of nb) { x += p.getX(j); y += p.getY(j); z += p.getZ(j); }
            const k = 0.5 / nb.length;
            moved.push([i, p.getX(i) * 0.5 + x * k, p.getY(i) * 0.5 + y * k, p.getZ(i) * 0.5 + z * k]);
          }
          for (const [i, x, y, z] of moved) p.setXYZ(i, x, y, z);
        }
      }
      g.computeVertexNormals();
    }
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndex, 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeight, 4));
    return g;
  };
  const mat = (name, color, extra = {}) => Object.assign(new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0, ...extra }), { name });
  const add = (geo, material, name) => {
    const m = new THREE.SkinnedMesh(geo, material);
    m.name = name;
    m.castShadow = m.receiveShadow = true;
    m.frustumCulled = false;
    body.add(m);
    m.bind(skeleton);
    return m;
  };

  // vêtements MakeHuman : chaque sommet suit 3 sommets du corps déformé (poids + décalage mis à
  // l'échelle de la morphologie), et hérite de leurs poids de peau : il bouge avec le squelette.
  const hidden = new Set(); // sommets du corps recouverts (listés par le vêtement)
  let suitPos = null; // sommets de la tenue ajustée (pour caler les chaussures dessous)
  /** Pose un élément MakeHuman ajusté (vêtement, cheveux, sourcils, cils, yeux) avec `material`. */
  const fitted = (c, key, material, { adjust = null, hide = true, prepareGeo = null } = {}) => {
    const nv = c.refs.length / 3, pos = new Float32Array(nv * 3);
    const ratio = (axis) => {
      const [a, b, ref] = c.scale[axis], k = { x: 0, y: 1, z: 2 }[axis];
      return Math.abs(P[a * 3 + k] - P[b * 3 + k]) / ref;
    };
    const sc = [ratio("x"), ratio("y"), ratio("z")];
    const sIdx = new Uint16Array(nv * 4), sW = new Float32Array(nv * 4);
    for (let v = 0; v < nv; v++) {
      const bw = new Map();
      for (let k = 0; k < 3; k++) {
        const r = c.refs[v * 3 + k], w = c.w[v * 3 + k];
        for (let a = 0; a < 3; a++) pos[v * 3 + a] += w * P[r * 3 + a];
        for (let j = 0; j < 4; j++) bw.set(skinIndex[r * 4 + j], (bw.get(skinIndex[r * 4 + j]) || 0) + Math.abs(w) * skinWeight[r * 4 + j]);
      }
      for (let a = 0; a < 3; a++) pos[v * 3 + a] += c.d[v * 3 + a] * sc[a];
      const top4 = [...bw.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4), sum = top4.reduce((s, [, w]) => s + w, 0) || 1;
      top4.forEach(([b, w], j) => { sIdx[v * 4 + j] = b; sW[v * 4 + j] = w / sum; });
    }
    adjust?.(pos, nv);
    // normales lissées sur les sommets du vêtement (pas sur les coins : pas de couture visible)
    const nrm = new Float32Array(nv * 3), T = c.triangles, C = c.corners;
    const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
    for (let k = 0; k < T.length; k += 3) {
      const [a, b, d] = [C[T[k]], C[T[k + 1]], C[T[k + 2]]];
      va.fromArray(pos, a * 3); vb.fromArray(pos, b * 3).sub(va); vc.fromArray(pos, d * 3).sub(va);
      vb.cross(vc);
      for (const i of [a, b, d]) { nrm[i * 3] += vb.x; nrm[i * 3 + 1] += vb.y; nrm[i * 3 + 2] += vb.z; }
    }
    const nc = C.length, cp = new Float32Array(nc * 3), cn = new Float32Array(nc * 3), ci = new Uint16Array(nc * 4), cw = new Float32Array(nc * 4);
    for (let k = 0; k < nc; k++) {
      const v = C[k];
      cp.set(pos.subarray(v * 3, v * 3 + 3), k * 3);
      va.fromArray(nrm, v * 3).normalize().toArray(cn, k * 3);
      ci.set(sIdx.subarray(v * 4, v * 4 + 4), k * 4);
      cw.set(sW.subarray(v * 4, v * 4 + 4), k * 4);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(cp, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(cn, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(c.uv, 2));
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(ci, 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(cw, 4));
    g.setIndex(T);
    prepareGeo?.(g);
    g.userData.morphMap = { kind: "refs", corners: C, refs: c.refs, w: c.w };
    const m = material;
    add(g, m, key).renderOrder = c.zDepth;
    if (hide) for (const i of c.delete) hidden.add(i);
    return pos;
  };
  const garment = (key, name, adjust = null) => {
    const c = D.clothes?.[key];
    if (!c) return false;
    const m = new THREE.MeshStandardMaterial({ color: o.tint, roughness: 0.85, metalness: 0, alphaTest: 0.5, side: THREE.DoubleSide }); // intérieur visible aux ouvertures
    m.name = name;
    // couches : un vêtement plus extérieur (z_depth plus grand) l'emporte là où deux couches se
    // touchent (bas du pantalon sur la chaussure), comme l'ordre de superposition de MakeHuman
    Object.assign(m, { polygonOffset: true, polygonOffsetFactor: -c.zDepth / 25, polygonOffsetUnits: -c.zDepth / 5 });
    if (c.textures.diffuse) m.map = texture(c.textures.diffuse);
    if (c.textures.normal) m.normalMap = texture(c.textures.normal);
    const pos = fitted(c, key, m, { adjust });
    if (key === o.outfit) suitPos = pos;
    return true;
  };
  /** Matériau à texture alpha (cheveux, sourcils, cils), teinté vers `color` (moyenne de la texture -> couleur voulue). */
  const cardMat = (name, c, color, extra = {}) => {
    const url = c.textures.diffuse;
    const m = new THREE.MeshPhysicalMaterial({
      color: tintFor(url, color), map: url ? texture(url) : null, roughness: 0.5, metalness: 0,
      alphaTest: 0.3, alphaToCoverage: true, side: THREE.DoubleSide, ...extra,
    });
    m.name = name;
    return m;
  };



  // yeux : globes MakeHuman texturés (iris de la couleur la plus proche), aspect humide
  const eyeTex = nearestEyeTexture(o.eyes);
  if (D.eyes?.mesh && eyeTex) {
    // la texture réserve un disque (coin bas-droit, alpha 0) à la cornée : ces faces deviennent
    // une coque de verre qui ne fait que refléter (reflets humides sur l'iris)
    const eyeMat = Object.assign(new THREE.MeshPhysicalMaterial({ map: texture(eyeTex), roughness: 0.35, metalness: 0 }), { name: "Yeux" });
    const cornea = Object.assign(new THREE.MeshPhysicalMaterial({
      color: 0xffffff, roughness: 0.02, metalness: 0, transmission: 1, thickness: 0, ior: 1.376, specularIntensity: 1,
    }), { name: "Cornée" });
    fitted(D.eyes.mesh, "yeux", [eyeMat, cornea], {
      hide: false,
      prepareGeo: (g) => {
        const uv = g.attributes.uv.array, I = g.index.array, ball = [], glass = [];
        for (let k = 0; k < I.length; k += 3) {
          const tri = [I[k], I[k + 1], I[k + 2]];
          (tri.every((i) => uv[i * 2] > 0.86 && uv[i * 2 + 1] < 0.14) ? glass : ball).push(...tri);
        }
        g.setIndex([...ball, ...glass]);
        g.addGroup(0, ball.length, 0);
        g.addGroup(ball.length, glass.length, 1);
      },
    });
  } else {
    for (const key of ["eyeL", "eyeR"]) {
      const tris = D.helpers[key];
      const g = geoFor(tris);
      const ids = [...new Set(tris)];
      const c = centroid(ids).multiplyScalar(1); // déjà en mètres (P a été converti)
      const col = new Float32Array(n * 3).fill(1);
      const iris = new THREE.Color(o.eyes), white = new THREE.Color("#f1ede6"), pupil = new THREE.Color("#0b0b0e");
      for (const i of ids) {
        const v = new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]).sub(c).normalize();
        const k = v.z > 0.93 ? pupil : v.z > 0.78 ? iris : white;
        col[i * 3] = k.r; col[i * 3 + 1] = k.g; col[i * 3 + 2] = k.b;
      }
      g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
      add(g, mat("Yeux", "#ffffff", { vertexColors: true, roughness: 0.1 }), key);
    }
  }
  const lash = D.lashes?.[o.lashes];
  if (lash) fitted(lash, "cils", cardMat("Cils", lash, "#1a1210", { roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 }), { hide: false });
  else add(geoFor(D.helpers.lashes), mat("Cils", "#140e0c", { roughness: 0.8, side: THREE.DoubleSide }), "cils");

  // triangles du corps dont les trois sommets vérifient une condition
  const region = (pred) => {
    const out = [];
    const T = D.triangles;
    for (let k = 0; k < T.length; k += 3) if (pred(T[k]) && pred(T[k + 1]) && pred(T[k + 2])) out.push(T[k], T[k + 1], T[k + 2]);
    return out;
  };
  // cheveux : vraies coiffures MakeHuman (cartes de mèches à transparence), teintées
  const eyeC = centroid([...D.joints["l-eye"], ...D.joints["r-eye"]]);
  const front = (i) => P[i * 3 + 2] > eyeC.z - 0.035 && P[i * 3 + 1] < eyeC.y + 0.035;
  const scalp = region((i) => dominant[i] === B.Tete && !front(i) && (P[i * 3 + 1] > eyeC.y + 0.03 || (P[i * 3 + 2] < eyeC.z - 0.08 && P[i * 3 + 1] > eyeC.y - 0.06)));
  const style = LEGACY_HAIR[o.hairStyle] || o.hairStyle;
  const hairC = D.hair?.[style];
  if (style === "rase") add(geoFor(scalp, 0.0015, 0.5), mat("Cheveux", new THREE.Color(o.hair).lerp(new THREE.Color(o.skin), 0.55), { roughness: 0.7 }), "cheveux");
  let hairPos = null;
  if (style !== "rase" && hairC) {
    hairPos = fitted(hairC, "cheveux", cardMat("Cheveux", hairC, o.hair, {
      roughness: 0.6, specularIntensity: 0.35, sheenRoughness: 0.45, sheen: 1, sheenColor: new THREE.Color(o.hair).multiplyScalar(0.25), envMapIntensity: 0.5, ...OUTER,
    }), { hide: false });
  }
  // sourcils
  const brow = D.brows?.[o.brows];
  if (brow) fitted(brow, "sourcils", cardMat("Sourcils", brow, new THREE.Color(o.hair).multiplyScalar(0.85), { roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 }), { hide: false });

  const suit = SUITS[o.outfit] ? garment(o.outfit, "Tenue") : false;
  // le haut d'une chaussure peut dépasser d'un pantalon serré : ce qui est au-dessus de l'ourlet
  // (dans la jambe du pantalon) est resserré vers la cheville
  const tuckShoes = (pos, nv) => {
    if (!suitPos) return;
    for (const [side, ankle] of [[1, at.PiedG], [-1, at.PiedD]]) {
      let hem = Infinity;
      for (let v = 0; v < suitPos.length / 3; v++) {
        const x = suitPos[v * 3], y = suitPos[v * 3 + 1];
        if (x * side > 0.02 && y < at.JambeG.y) hem = Math.min(hem, y);
      }
      if (hem === Infinity) continue; // tenue sans jambes de pantalon (jupe, robe courte)
      for (let v = 0; v < nv; v++) {
        if (pos[v * 3] * side <= 0) continue;
        const y = pos[v * 3 + 1], k = Math.min(1, Math.max(0, (y - (hem - 0.012)) / 0.02));
        if (!k) continue;
        const f = 1 - 0.14 * k;
        pos[v * 3] = ankle.x + (pos[v * 3] - ankle.x) * f;
        pos[v * 3 + 2] = ankle.z + (pos[v * 3 + 2] - ankle.z) * f;
      }
    }
  };
  const shoes3d = o.shoes3d !== "simple" ? garment(o.shoes3d, "Chaussures", tuckShoes) : false;

  // vêtements simples (coques lissées du corps)
  const waistY = (at.Hanches.y + at.Torse.y) / 2;
  const isTop = (i) => {
    const b = dominant[i];
    const high = P[i * 3 + 1] > waistY - 0.03;
    return ((b === B.Torse || b === B.Hanches) && high) || b === B.BrasG || b === B.BrasD || b === B.AvantBrasG || b === B.AvantBrasD
      || (b === B.Tete && P[i * 3 + 1] < at.Tete.y + 0.01);
  };
  // motif et matière des vêtements simples (et des calques) ; coordonnées de texture « en tube »
  const CHILD = { Hanches: "Torse", Torse: "Tete", BrasG: "AvantBrasG", AvantBrasG: "MainG", BrasD: "AvantBrasD", AvantBrasD: "MainD", CuisseG: "JambeG", JambeG: "PiedG", CuisseD: "JambeD", JambeD: "PiedD" };
  const SEG = Object.fromEntries(BONE_NAMES.map((b) => {
    const a = at[b], c = CHILD[b];
    if (c) return [b, { a, b: at[c] }];
    const dir = a.clone().sub(at[RIG[b][1]]).normalize();
    return [b, { a, b: a.clone().addScaledVector(dir, 0.12) }];
  }));
  const axisOf = (i) => SEG[BONE_NAMES[dominant[i]]];
  const spec = (color, color2, pattern, fabric) => ({ color, color2, fabric, pattern: imgPath(pattern) ? "uni" : pattern, image: IMAGES.get(imgPath(pattern)) || null });
  const dress = (g, sp) => (sp.image || (sp.pattern && sp.pattern !== "uni") ? tubeUV(g, axisOf, +o.patternScale || 0.14) : g);
  const topSpec = spec(o.top, o.topColor2, o.topPattern, o.topFabric), botSpec = spec(o.bottom, o.bottomColor2, o.bottomPattern, o.bottomFabric);
  if (!suit) add(dress(geoFor(region(isTop), 0.013, 3, 3), topSpec), fabricMaterial("Haut", topSpec), "haut");
  if (suit) { /* tenue MakeHuman */ } else if (o.outfit !== "robe") {
    // pantalon : coque du bassin et des jambes, jupe : la coque « jupe » de MakeHuman
    if (o.outfit === "tenue") {
      // même zone que la peau cachée (bassin + jambes sous la taille) : aucun trou possible entre les deux
      const tri = region((i) => [B.Torse, B.Hanches, B.CuisseG, B.CuisseD, B.JambeG, B.JambeD].includes(dominant[i]) && P[i * 3 + 1] < waistY + 0.02);
      add(dress(geoFor(tri, 0.006, 1.2), botSpec), fabricMaterial("Bas", botSpec), "bas");
    }
    else {
      add(dress(geoFor(region((i) => dominant[i] === B.Hanches || dominant[i] === B.CuisseG || dominant[i] === B.CuisseD), 0.005, 1.2), botSpec), fabricMaterial("Bas", botSpec), "dessous");
      add(dress(geoFor(D.helpers.skirt, 0.005), botSpec), fabricMaterial("Bas", botSpec, { side: THREE.DoubleSide }), "jupe");
    }
  } else {
    add(dress(geoFor(region((i) => dominant[i] === B.Hanches || dominant[i] === B.CuisseG || dominant[i] === B.CuisseD), 0.006, 1.5), topSpec), fabricMaterial("Haut", topSpec), "robe-haut");
    add(dress(geoFor(D.helpers.skirt, 0.006), topSpec), fabricMaterial("Haut", topSpec, { side: THREE.DoubleSide }), "robe-jupe");
  }
  if (!shoes3d) add(geoFor(region((i) => dominant[i] === B.PiedG || dominant[i] === B.PiedD), 0.008, 0.8), mat("Chaussures", o.shoes, { roughness: 0.45 }), "chaussures");

  // peau visible seulement : visage, cou, mains, et ce que la tenue laisse découvert
  const covered = new Set();
  const cover = (tris) => { for (let k = 0; k < tris.length; k += 3) covered.add(`${tris[k]},${tris[k + 1]},${tris[k + 2]}`); };

  // calques : vêtements par-dessus et accessoires (voir LAYER_TYPES)
  buildLayers({ o, D, P, at, B, bones, body, dominant, region, geoFor, add, cover, dress, spec, axisOf, eyeC, waistY, centroid });
  if (!suit) cover(region(isTop));
  if (suit) { /* peau cachée : liste du vêtement (hidden) */ } else if (o.outfit === "tenue") cover(region((i) => [B.Torse, B.Hanches, B.CuisseG, B.CuisseD, B.JambeG, B.JambeD].includes(dominant[i]) && P[i * 3 + 1] < waistY + 0.02));
  else cover(region((i) => dominant[i] === B.Hanches || dominant[i] === B.CuisseG || dominant[i] === B.CuisseD));
  if (!shoes3d) cover(region((i) => dominant[i] === B.PiedG || dominant[i] === B.PiedD));
  // la peau cachée par la tenue s'arrête 2 rangs de sommets sous le bord du vêtement : un col ou
  // une manche un peu décollés ne laissent pas voir de vide (sinon : bande noire au cou)
  if (hidden.size) {
    const T = D.triangles;
    for (let ring = 0; ring < 2; ring++) {
      const edge = new Set();
      for (let k = 0; k < T.length; k += 3) {
        const h = [hidden.has(T[k]), hidden.has(T[k + 1]), hidden.has(T[k + 2])];
        if (h.some(Boolean) && !h.every(Boolean)) for (let j = 0; j < 3; j++) if (h[j]) edge.add(T[k + j]);
      }
      for (const i of edge) hidden.delete(i);
    }
  }
  const skinTris = [];
  for (let k = 0; k < D.triangles.length; k += 3) {
    const tri = [D.triangles[k], D.triangles[k + 1], D.triangles[k + 2]];
    if (!covered.has(tri.join(",")) && !tri.some((i) => hidden.has(i))) skinTris.push(...tri);
  }
  const skinUrl = o.skinMode !== "unie" ? D.skins?.[skinKey(o, D.skins)] : null;
  if (skinUrl && D.bodyUV) {
    // peau MakeHuman (selon âge, sexe, origine) : coins à coordonnées de texture, normales lissées
    // sur les sommets (pas de couture), légère brillance de peau (sheen) pour la diffusion ;
    // force du sheen portée par sa couleur (glTF ne garde que la couleur : rechargé, même rendu)
    const keep = new Set();
    for (let k = 0; k < skinTris.length; k += 3) keep.add(`${skinTris[k]},${skinTris[k + 1]},${skinTris[k + 2]}`);
    const U = D.bodyUV, T = D.triangles, idx = [];
    for (let k = 0; k < T.length; k += 3) if (keep.has(`${T[k]},${T[k + 1]},${T[k + 2]}`)) idx.push(U.triangles[k], U.triangles[k + 1], U.triangles[k + 2]);
    const vn = new Float32Array(n * 3), va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
    for (let k = 0; k < T.length; k += 3) {
      va.fromArray(P, T[k] * 3); vb.fromArray(P, T[k + 1] * 3).sub(va); vc.fromArray(P, T[k + 2] * 3).sub(va);
      vb.cross(vc);
      for (let j = 0; j < 3; j++) { const i = T[k + j] * 3; vn[i] += vb.x; vn[i + 1] += vb.y; vn[i + 2] += vb.z; }
    }
    const nc = U.corners.length, cp = new Float32Array(nc * 3), cn = new Float32Array(nc * 3), ci = new Uint16Array(nc * 4), cw = new Float32Array(nc * 4);
    for (let k = 0; k < nc; k++) {
      const v = U.corners[k];
      cp.set(P.subarray(v * 3, v * 3 + 3), k * 3);
      va.fromArray(vn, v * 3).normalize().toArray(cn, k * 3);
      ci.set(skinIndex.subarray(v * 4, v * 4 + 4), k * 4);
      cw.set(skinWeight.subarray(v * 4, v * 4 + 4), k * 4);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(cp, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(cn, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(U.uv, 2));
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(ci, 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(cw, 4));
    g.setIndex(idx);
    // racines des cheveux : la peau sous la coiffure prend la couleur des cheveux, en fondu vers la
    // lisière (pas de marches nettes entre les mèches et le front ou les tempes)
    let rooted = false;
    if (hairPos) {
      // couverture : y a-t-il des mèches juste au-dessus du sommet, le long de sa normale ?
      const hc = new THREE.Color(o.hair).multiplyScalar(0.75), cov = new Float32Array(n);
      const hn = hairPos.length / 3, step = Math.max(1, Math.floor(hn / 8000)), nrm = new THREE.Vector3();
      for (let i = 0; i < n; i++) {
        if (dominant[i] !== B.Tete) continue;
        const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
        nrm.fromArray(vn, i * 3).normalize();
        for (let v = 0; v < hn; v += step) {
          const dx = hairPos[v * 3] - x, dy = hairPos[v * 3 + 1] - y, dz = hairPos[v * 3 + 2] - z;
          const along = dx * nrm.x + dy * nrm.y + dz * nrm.z;
          if (along < -0.004 || along > 0.03) continue;
          const px = dx - along * nrm.x, py = dy - along * nrm.y, pz = dz - along * nrm.z;
          if (px * px + py * py + pz * pz < 0.004 * 0.004) { cov[i] = 1; break; }
        }
      }
      // fondu : on lisse la couverture sur les voisins (bord doux), puis on la resserre vers
      // l'intérieur pour que la teinte ne dépasse pas des mèches
      for (let it = 0; it < 3; it++) {
        const sum = new Float32Array(n), cnt = new Float32Array(n), T = D.triangles;
        for (let k = 0; k < T.length; k += 3) for (let j = 0; j < 3; j++) {
          const a = T[k + j];
          if (dominant[a] !== B.Tete) continue;
          for (let m = 0; m < 3; m++) { sum[a] += cov[T[k + m]]; cnt[a]++; }
        }
        for (let i = 0; i < n; i++) if (cnt[i]) cov[i] = sum[i] / cnt[i];
      }
      const near = new Float32Array(n);
      for (let i = 0; i < n; i++) near[i] = Math.min(1, Math.max(0, (cov[i] - 0.3) / 0.6));
      const col = new Float32Array(nc * 3);
      for (let k = 0; k < nc; k++) {
        const t = near[U.corners[k]], w = t * t * (3 - 2 * t) * 0.9;
        col[k * 3] = 1 + (hc.r - 1) * w; col[k * 3 + 1] = 1 + (hc.g - 1) * w; col[k * 3 + 2] = 1 + (hc.b - 1) * w;
        if (w > 0) rooted = true;
      }
      g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    }
    const sm = new THREE.MeshPhysicalMaterial({ vertexColors: rooted,
      map: texture(skinUrl), color: o.skinMode === "teinte" ? tintFor(skinUrl, o.skin) : new THREE.Color(1, 1, 1),
      roughness: 0.52, metalness: 0, specularIntensity: 0.45, sheen: 1, sheenRoughness: 0.55, sheenColor: new THREE.Color("#ff8f73").multiplyScalar(0.35),
    });
    sm.name = "Peau";
    g.userData.morphMap = { kind: "corners", corners: U.corners };
    add(g, applySkinShading(sm), "corps");
  } else add(geoFor(skinTris), mat("Peau", o.skin, { roughness: 0.55 }), "corps");

  // fond de bouche sombre derrière les lèvres : visible seulement quand la mâchoire s'ouvre
  {
    const chin = centroid(D.joints.jaw), mo = centroid(D.joints.mouth), k = s * 10;
    const lipY = lipSlit(P);
    let front = -Infinity;
    for (let i = 0; i < n; i++) if (dominant[i] === B.Tete && Math.abs(P[i * 3]) < 0.004 * k && Math.abs(P[i * 3 + 1] - lipY) < 0.004 * k) front = Math.max(front, P[i * 3 + 2]);
    if (Number.isFinite(front)) {
      const g = new THREE.SphereGeometry(1, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2);
      g.rotateX(-Math.PI / 2); // demi-sphère ouverte vers l'avant (creux de la bouche)
      g.scale(0.02 * k, 0.016 * k, 0.03 * k);
      g.translate(0, lipY - 0.004 * k, front - 0.022 * k);
      add(rigid(g, B.Tete), mat("Bouche", "#3a1616", { roughness: 0.8, side: THREE.DoubleSide }), "bouche");
    }
  }

  // 6) animations (mêmes que les humains procéduraux, bras de repos plus écartés chez MakeHuman)
  const restArm = Math.atan2(Math.abs(at.AvantBrasG.x - at.BrasG.x), at.BrasG.y - at.AvantBrasG.y);
  root.animations = lowerArms(humanClips(bones.Hanches.position.y), restArm - 0.26);
  // pose de repos (sans animation) : bras le long du corps aussi ; la peau est déjà liée au
  // squelette en pose A, la rotation des os la déforme donc normalement
  bones.BrasG.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -(restArm - 0.26));
  bones.BrasD.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), restArm - 0.26);
  root.updateMatrixWorld(true);
  addExpressions({ o, D, P, n, s, body, at, dominant, B, centroid });
  return root;
}

// ------------------------------------------------------------- calques
/** Calques proposés : vêtements par-dessus la tenue et accessoires (et réglages par défaut). */
export const LAYER_TYPES = {
  gilet: { label: "Gilet sans manches", color: "#3a3f52", fabric: "laine" },
  veste: { label: "Veste", color: "#2a2f3a", fabric: "coton" },
  veste_ouverte: { label: "Veste ouverte", color: "#4a3a2a", fabric: "cuir" },
  sweat: { label: "Pull épais", color: "#7a2a2a", fabric: "laine", pattern: "tricot" },
  manteau: { label: "Manteau long", color: "#2b2b30", fabric: "laine" },
  cape: { label: "Cape", color: "#5a1a1a", fabric: "velours" },
  echarpe: { label: "Écharpe", color: "#c8423a", fabric: "laine", pattern: "ecossais", color2: "#2a2a40" },
  collier: { label: "Collier", color: "#d4a640", fabric: "or" },
  ceinture: { label: "Ceinture", color: "#3a2618", fabric: "cuir" },
  gants: { label: "Gants", color: "#1f1f24", fabric: "cuir" },
  brassards: { label: "Brassards (avant-bras)", color: "#4a3a2a", fabric: "cuir" },
  bottes: { label: "Bottes hautes", color: "#2a1f18", fabric: "cuir" },
  jambieres: { label: "Jambières (tibias)", color: "#9aa0a8", fabric: "metal" },
  plastron: { label: "Plastron d'armure", color: "#9aa0a8", fabric: "metal" },
  epaulieres: { label: "Épaulières", color: "#9aa0a8", fabric: "metal" },
  bandeau: { label: "Bandeau (front)", color: "#2a3a6b", fabric: "coton" },
  bonnet: { label: "Bonnet", color: "#3a6fd8", fabric: "laine", pattern: "tricot" },
  chapeau: { label: "Chapeau", color: "#3a2a1e", fabric: "laine" },
  casquette: { label: "Casquette", color: "#c8423a", fabric: "coton" },
  lunettes: { label: "Lunettes", color: "#1a1a1a", fabric: "metal" },
  sac: { label: "Sac en bandoulière", color: "#6b4a2b", fabric: "cuir" },
  import: { label: "Importé (.glb de la bibliothèque)", color: "#ffffff", fabric: "plastique" },
};

function buildLayers({ o, D, P, at, B, bones, body, dominant, region, geoFor, add, cover, dress, spec, eyeC, waistY, centroid }) {
  const x = (i) => P[i * 3], y = (i) => P[i * 3 + 1], z = (i) => P[i * 3 + 2], d = (i) => dominant[i];
  const k = o.height / 1.72;
  const neckY = at.Tete.y, jawY = centroid(D.joints.jaw).y, hipY = at.Hanches.y;
  const isArm = (i) => [B.BrasG, B.BrasD, B.AvantBrasG, B.AvantBrasD].includes(d(i));
  const isTorso = (i) => d(i) === B.Torse || (d(i) === B.Hanches && y(i) > hipY - 0.02);
  const front = (i) => z(i) > at.Torse.z - 0.01;
  const along = (i, bone, child) => { // position 0..1 le long d'un os
    const a = at[bone], b = at[child], ab = b.clone().sub(a);
    return new THREE.Vector3(x(i), y(i), z(i)).sub(a).dot(ab) / ab.lengthSq();
  };
  const shoulder = (i) => Math.min(new THREE.Vector3(x(i), y(i), z(i)).distanceTo(at.BrasG), new THREE.Vector3(x(i), y(i), z(i)).distanceTo(at.BrasD));
  const browTop = eyeC.y + 0.03 * k;
  const jacket = (i) => (isTorso(i) || (d(i) === B.Hanches && y(i) > hipY - 0.12) || isArm(i)) && y(i) < neckY - 0.01;
  // coques : zone du corps, épaisseur (m), lissage (cm), passes de lissage du buste, ouverte (double face)
  const SHELLS = {
    gilet: [(i) => isTorso(i) && y(i) < neckY - 0.03, 0.024, 3, 3],
    veste: [jacket, 0.03, 3, 3],
    veste_ouverte: [(i) => jacket(i) && !(front(i) && Math.abs(x(i)) < 0.035 * k && !isArm(i)), 0.03, 3, 3],
    sweat: [(i) => (jacket(i) || (d(i) === B.Hanches && y(i) > hipY - 0.06)), 0.026, 4, 3],
    manteau: [jacket, 0.036, 3, 3],
    echarpe: [(i) => (d(i) === B.Tete || d(i) === B.Torse) && y(i) > neckY - 0.06 * k && y(i) < jawY - 0.025 * k, 0.03, 2, 0],
    collier: [(i) => (d(i) === B.Tete || d(i) === B.Torse) && y(i) > neckY - 0.05 * k && y(i) < neckY - 0.035 * k, 0.012, 0.6, 0],
    ceinture: [(i) => (d(i) === B.Hanches || d(i) === B.Torse) && Math.abs(y(i) - waistY) < 0.022 * k, 0.022, 1, 0],
    gants: [(i) => d(i) === B.MainG || d(i) === B.MainD, 0.003, 0, 0],
    brassards: [(i) => (d(i) === B.AvantBrasG && along(i, "AvantBrasG", "MainG") > 0.45) || (d(i) === B.AvantBrasD && along(i, "AvantBrasD", "MainD") > 0.45), 0.012, 1, 0],
    bottes: [(i) => (d(i) === B.JambeG || d(i) === B.JambeD || d(i) === B.PiedG || d(i) === B.PiedD) && y(i) < at.JambeG.y - 0.05 * k, 0.014, 1.2, 0],
    jambieres: [(i) => (d(i) === B.JambeG || d(i) === B.JambeD) && y(i) < at.JambeG.y - 0.02 * k && y(i) > at.PiedG.y + 0.05 * k && z(i) > at.JambeG.z - 0.01, 0.03, 1.5, 0],
    plastron: [(i) => isTorso(i) && y(i) < neckY - 0.04 * k && y(i) > waistY - 0.03 && front(i), 0.05, 4, 2],
    epaulieres: [(i) => (isArm(i) || d(i) === B.Torse) && shoulder(i) < 0.11 * k && y(i) > at.BrasG.y - 0.07 * k, 0.045, 2, 0],
    bandeau: [(i) => d(i) === B.Tete && y(i) > browTop && y(i) < browTop + 0.028 * k, 0.005, 0.6, 0],
    bonnet: [(i) => d(i) === B.Tete && y(i) > eyeC.y + 0.035 * k, 0.026, 2, 0],
  };
  const OPEN = new Set(["veste_ouverte", "manteau", "echarpe", "cape", "collier"]);
  const headTop = (() => { let t = -Infinity; for (let i = 0; i < D.vertexCount; i++) if (d(i) === B.Tete) t = Math.max(t, y(i)); return t; })();
  const headIds = []; for (let i = 0; i < D.vertexCount; i++) if (d(i) === B.Tete && y(i) > eyeC.y) headIds.push(i);
  const headC = centroid(headIds);
  let rx = 0, rz = 0; for (const i of headIds) { rx = Math.max(rx, Math.abs(x(i) - headC.x)); rz = Math.max(rz, Math.abs(z(i) - headC.z)); }
  const used = {};
  (o.layers || []).forEach((L, idx) => {
    const T = LAYER_TYPES[L.type];
    if (!T) return;
    const sp = spec(L.color || T.color, L.color2 || T.color2 || "#ffffff", L.pattern || T.pattern || "uni", L.fabric || T.fabric);
    const name = `${T.label}${used[L.type] ? ` ${used[L.type] + 1}` : ""}`;
    used[L.type] = (used[L.type] || 0) + 1;
    const layerMat = (extra = {}) => fabricMaterial(name, sp, { polygonOffset: true, polygonOffsetFactor: -2 - idx * 0.2, polygonOffsetUnits: -8 - idx, side: OPEN.has(L.type) ? THREE.DoubleSide : THREE.FrontSide, ...extra });
    const key = `calque-${idx}-${L.type}`;
    if (SHELLS[L.type]) {
      const [pred, off, sm, passes] = SHELLS[L.type];
      const tris = region(pred);
      if (!tris.length) return;
      add(dress(geoFor(tris, off * (1 + idx * 0.08), sm, passes), sp), layerMat(), key);
      if (L.type === "manteau") add(dress(geoFor(D.helpers.skirt, 0.04), sp), layerMat(), `${key}-bas`);
      if (L.type === "gants") cover(tris);
      return;
    }
    const at3 = (g, bone) => { const m = add(rigid(g, B[bone]), layerMat(), key); return m; };
    if (L.type === "chapeau") {
      const r = Math.max(rx, rz) * 1.08, base = headTop - 0.07 * k;
      const crown = new THREE.CylinderGeometry(r * 0.92, r, 0.12 * k, 40, 1, false);
      crown.translate(headC.x, base + 0.06 * k, headC.z);
      const brim = new THREE.CylinderGeometry(r * 1.85, r * 1.85, 0.008 * k, 48);
      brim.translate(headC.x, base, headC.z);
      const g = mergeGeometries([crown.toNonIndexed(), brim.toNonIndexed()]);
      g.scale(1, 1, 1);
      at3(g, "Tete");
    } else if (L.type === "casquette") {
      const r = Math.max(rx, rz) * 1.06, base = headTop - 0.085 * k;
      const dome = new THREE.SphereGeometry(r, 32, 12, 0, Math.PI * 2, 0, Math.PI / 2);
      dome.scale(rx * 1.08 / r, 0.85, rz * 1.08 / r);
      dome.translate(headC.x, base, headC.z);
      const visor = new THREE.CylinderGeometry(r * 0.85, r * 0.85, 0.006 * k, 32, 1, false, -Math.PI / 2, Math.PI);
      visor.scale(1, 1, 0.9);
      visor.translate(headC.x, base + 0.004, headC.z + rz * 0.75);
      at3(mergeGeometries([dome.toNonIndexed(), visor.toNonIndexed()]), "Tete");
    } else if (L.type === "lunettes") {
      const cL = centroid(D.joints["l-eye"]), cR = centroid(D.joints["r-eye"]);
      // largeur aux tempes (devant les oreilles) : les branches rentrent dans les cheveux
      let half = 0;
      for (const i of headIds) if (Math.abs(y(i) - eyeC.y) < 0.02 && z(i) > eyeC.z - 0.035 * k) half = Math.max(half, Math.abs(x(i) - headC.x));
      const rr = 0.021 * k, zf = Math.max(cL.z, cR.z) + 0.026 * k, parts = [];
      for (const c of [cL, cR]) { const t = new THREE.TorusGeometry(rr, 0.0022 * k, 8, 36); t.translate(c.x, c.y, zf); parts.push(t.toNonIndexed()); }
      const bridge = new THREE.CylinderGeometry(0.0018 * k, 0.0018 * k, Math.abs(cL.x - cR.x) - 2 * rr, 8);
      bridge.rotateZ(Math.PI / 2); bridge.translate((cL.x + cR.x) / 2, eyeC.y + rr * 0.4, zf); parts.push(bridge.toNonIndexed());
      for (const c of [cL, cR]) {
        const side = Math.sign(c.x - headC.x) || 1, len = 0.07 * k;
        const t = new THREE.BoxGeometry(0.003 * k, 0.003 * k, len);
        t.translate(headC.x + side * (half + 0.004), eyeC.y + rr * 0.3, zf - len / 2); parts.push(t.toNonIndexed());
        const hinge = new THREE.BoxGeometry(Math.abs(headC.x + side * (half + 0.004) - (c.x + side * rr)), 0.003 * k, 0.003 * k);
        hinge.translate((headC.x + side * (half + 0.004) + c.x + side * rr) / 2, eyeC.y + rr * 0.3, zf); parts.push(hinge.toNonIndexed());
      }
      at3(mergeGeometries(parts), "Tete");
      const lens = mergeGeometries([cL, cR].map((c) => { const g = new THREE.CircleGeometry(rr * 0.97, 32); g.translate(c.x, c.y, zf); return g.toNonIndexed(); }));
      add(rigid(lens, B.Tete), fabricMaterial(`${name} (verres)`, { color: L.color2 || "#a8c4d8", fabric: "verre" }), `${key}-verres`);
    } else if (L.type === "cape") {
      const top = neckY - 0.02 * k, bottom = at.JambeG.y - 0.06 * k, w = Math.abs(at.BrasG.x - at.BrasD.x) + 0.12 * k;
      let back = Infinity; for (let i = 0; i < D.vertexCount; i++) if (d(i) === B.Torse && Math.abs(y(i) - at.BrasG.y) < 0.05) back = Math.min(back, z(i));
      const g = new THREE.PlaneGeometry(1, 1, 16, 28), p = g.attributes.position;
      for (let v = 0; v < p.count; v++) {
        const u = p.getX(v) + 0.5, h = 0.5 - p.getY(v); // u : 0..1 gauche-droite, h : 0 en haut
        const width = w * (1 + 0.5 * h), xx = (u - 0.5) * width;
        const bulge = 0.06 * k * (1 - (2 * u - 1) ** 2) + 0.05 * k * h;
        p.setXYZ(v, xx, top - h * (top - bottom), back - 0.035 * k - bulge);
      }
      g.computeVertexNormals();
      at3(g, "Torse");
    } else if (L.type === "sac") {
      // bandoulière : bande du buste entre l'épaule gauche et la hanche droite
      const a = at.BrasG.clone(), b = at.CuisseD.clone(), dir = b.clone().sub(a).normalize();
      const nrm = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 0, 1)).normalize();
      const strap = region((i) => (isTorso(i) || d(i) === B.Hanches) && Math.abs(new THREE.Vector3(x(i), y(i), z(i)).sub(a).dot(nrm)) < 0.02 * k);
      if (strap.length) add(dress(geoFor(strap, 0.03, 1, 0), sp), layerMat(), `${key}-sangle`);
      const bag = new THREE.BoxGeometry(0.26 * k, 0.2 * k, 0.08 * k);
      bag.translate(at.CuisseD.x - 0.13 * k, hipY - 0.04 * k, at.Hanches.z + 0.02);
      at3(bag, "Hanches");
    } else if (L.type === "import") {
      const gltf = IMPORTS.get(L.file);
      if (!gltf) return;
      const obj = SkeletonUtils.clone(gltf.scene);
      const recolor = (m) => { if (L.recolor && m.color) { m.color = new THREE.Color(L.color || "#ffffff"); } m.name ||= name; };
      let skinned = false;
      obj.traverse((m) => {
        if (!m.isMesh) return;
        m.material = Array.isArray(m.material) ? m.material.map((x) => x.clone()) : m.material.clone();
        [].concat(m.material).forEach(recolor);
        m.castShadow = m.receiveShadow = true;
        // vêtement fait dans Blender sur le squelette exporté par Argla : os retrouvés par leur nom
        if (m.isSkinnedMesh && m.skeleton.bones.every((bn) => bones[bn.name])) {
          m.bind(new THREE.Skeleton(m.skeleton.bones.map((bn) => bones[bn.name]), m.skeleton.boneInverses), m.bindMatrix);
          skinned = true;
        }
      });
      if (skinned) { obj.name = key; body.add(obj); return; }
      const holder = new THREE.Group();
      holder.name = key;
      holder.position.set(+L.px || 0, +L.py || 0, +L.pz || 0);
      holder.rotation.set(THREE.MathUtils.degToRad(+L.rx || 0), THREE.MathUtils.degToRad(+L.ry || 0), THREE.MathUtils.degToRad(+L.rz || 0));
      holder.scale.setScalar(+L.scale || 1);
      holder.add(obj);
      (bones[L.bone] || bones.Tete).add(holder);
    }
  });
}

// ------------------------------------------------------------- expressions (formes du visage)
// sommets du maillage MakeHuman hm08 : bas de la lèvre supérieure (474) et haut de la lèvre inférieure (523)
const lipSlit = (P) => (P[474 * 3 + 1] + P[523 * 3 + 1]) / 2;
function addExpressions({ o, D, P, n, s, body, at, dominant, B, centroid }) {
  const defs = {
    ...Object.fromEntries(Object.entries(EXPRESSIONS).map(([k2, v]) => [k2, v.units])),
    ...Object.fromEntries(Object.entries(o.customExpressions || {}).map(([k2, v]) => [k2, v.units || v])),
  };
  const faceUnits = Object.fromEntries(FACE.map(([key, , neg, pos]) => [key, [neg, pos]]));
  const head = (i) => dominant[i] === B.Tete;
  // paupières : rotation autour du centre de l'œil, jusqu'à la paupière opposée
  const lid = (side) => {
    const out = new Float32Array(n * 3);
    const c = centroid(D.joints[`${side}-eye`]), up = centroid(D.joints[`${side}-upperlid`]), lo = centroid(D.joints[`${side}-lowerlid`]);
    const r = up.distanceTo(c);
    const au = Math.atan2(up.y - c.y, up.z - c.z), al = Math.atan2(lo.y - c.y, lo.z - c.z);
    const close = Math.max(0.2, au - al);
    const v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      if (!head(i)) continue;
      v.set(P[i * 3] - c.x, P[i * 3 + 1] - c.y, P[i * 3 + 2] - c.z);
      if (v.z < -0.002 || Math.abs(v.x) > r * 1.8) continue;
      const dist = v.length();
      if (dist > r * 1.9) continue;
      // le sourcil et le haut de l'orbite ne suivent pas la paupière
      // (r ≈ 3,5 cm : le centre de l'œil MakeHuman est profond, d'où des seuils absolus en hauteur et en largeur)
      const ss = THREE.MathUtils.smoothstep, kk = s * 10;
      const w = (1 - ss(dist, r * 1.05, r * 1.6)) * (1 - ss(v.y, 0.013 * kk, 0.02 * kk)) * (1 - ss(Math.abs(v.x), 0.017 * kk, 0.026 * kk));
      if (w <= 0) continue;
      // sin(θ - ang) : un angle positif fait descendre le point ; haut descend, bas monte un peu
      const ang = (v.y >= 0 ? close * 0.85 : -close * 0.15) * w;
      const cy = Math.cos(ang), sy = Math.sin(ang);
      const ny = v.y * cy - v.z * sy, nz = v.y * sy + v.z * cy;
      out[i * 3 + 1] = ny - v.y; out[i * 3 + 2] = nz - v.z;
    }
    return out;
  };
  // mâchoire : le bas du visage tourne autour de l'articulation
  const jaw = () => {
    const out = new Float32Array(n * 3);
    // « jaw » de MakeHuman est la pointe du menton ; le pivot réel (ATM) est en arrière, au niveau de la bouche
    const chin = centroid(D.joints.jaw), m = centroid(D.joints.mouth);
    const k = s * 10; // échelle du visage (≈ 1 pour une taille moyenne)
    const lipY = lipSlit(P); // fente entre les deux lèvres (séparées dans le maillage de base)
    const piv = new THREE.Vector3(0, m.y, m.z - 0.03 * k);
    const v = new THREE.Vector3();
    const ss = THREE.MathUtils.smoothstep;
    for (let i = 0; i < n; i++) {
      if (!head(i)) continue;
      v.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      if (v.y > lipY + 0.001 * k || v.z < piv.z) continue;
      const below = ss(lipY - v.y, -0.0001 * k, 0.0004 * k); // lèvre inférieure entière, la supérieure reste
      const neck = 1 - ss(chin.y - v.y, 0.0, 0.03 * k); // sous le menton : le cou ne suit pas
      const fwd = ss(v.z - piv.z, 0.0, 0.05 * k); // près de l'oreille : immobile
      const w = below * neck * fwd;
      if (w <= 0) continue;
      const ang = 0.2 * w, ry = v.y - piv.y, rz = v.z - piv.z;
      const cy = Math.cos(ang), sy = Math.sin(ang);
      out[i * 3 + 1] = ry * cy - rz * sy - ry; out[i * 3 + 2] = ry * sy + rz * cy - rz;
    }
    return out;
  };
  const procedural = {};
  const unitDelta = (units) => {
    const out = new Float32Array(n * 3);
    for (const [key, raw] of Object.entries(units || {})) {
      const val = +raw || 0;
      if (!val) continue;
      if (key === "blinkL" || key === "blinkR" || key === "jaw") {
        const p = (procedural[key] ||= key === "jaw" ? jaw() : lid(key === "blinkL" ? "l" : "r"));
        for (let i = 0; i < p.length; i++) out[i] += p[i] * val;
        continue;
      }
      const names = faceUnits[key] ? faceUnits[key][val < 0 ? 0 : 1] : key.startsWith("t:") ? [`user:${key.slice(2)}`] : [];
      for (const nm of names) {
        const t = D.targets[nm];
        if (!t) continue;
        const w = Math.abs(val) * s;
        for (let q = 0; q < t.i.length; q++) {
          const i = t.i[q] * 3;
          out[i] += w * t.d[q * 3]; out[i + 1] += w * t.d[q * 3 + 1]; out[i + 2] += w * t.d[q * 3 + 2];
        }
      }
    }
    return out;
  };
  const keys = Object.keys(defs);
  if (!keys.length) return;
  const deltas = keys.map((k2) => unitDelta(defs[k2]));
  // sourcils et cheveux ne suivent pas les paupières (leurs sommets de référence peuvent y être)
  const noLid = (u) => Object.fromEntries(Object.entries(u || {}).filter(([k2]) => k2 !== "blinkL" && k2 !== "blinkR"));
  // … mais restent posés sur la peau : ils en gardent le déplacement vers l'avant
  const lidless = keys.map((k2, e) => {
    const u = defs[k2] || {}, rest = noLid(u);
    if (Object.keys(rest).length === Object.keys(u).length) return deltas[e];
    const out = unitDelta(rest), all = deltas[e];
    for (let i = 2; i < out.length; i += 3) out[i] = Math.max(out[i], all[i]);
    return out;
  });
  const meshes = body.children.filter((m) => m.isSkinnedMesh && ["corps", "sourcils", "cils", "cheveux"].includes(m.name));
  for (const m of meshes) {
    const map = m.geometry.userData.morphMap;
    const count = m.geometry.attributes.position.count;
    m.geometry.morphAttributes.position = (m.name === "sourcils" || m.name === "cheveux" ? lidless : deltas).map((bd, e) => {
      const arr = new Float32Array(count * 3);
      if (!map) arr.set(bd.subarray(0, count * 3));
      else if (map.kind === "corners") for (let c = 0; c < count; c++) { const v = map.corners[c] * 3; arr[c * 3] = bd[v]; arr[c * 3 + 1] = bd[v + 1]; arr[c * 3 + 2] = bd[v + 2]; }
      else {
        const nv = map.refs.length / 3, vd = new Float32Array(nv * 3);
        for (let v = 0; v < nv; v++) for (let q = 0; q < 3; q++) {
          const r = map.refs[v * 3 + q] * 3, w = map.w[v * 3 + q];
          vd[v * 3] += w * bd[r]; vd[v * 3 + 1] += w * bd[r + 1]; vd[v * 3 + 2] += w * bd[r + 2];
        }
        for (let c = 0; c < count; c++) { const v = map.corners[c] * 3; arr[c * 3] = vd[v]; arr[c * 3 + 1] = vd[v + 1]; arr[c * 3 + 2] = vd[v + 2]; }
      }
      const attr = new THREE.BufferAttribute(arr, 3);
      attr.name = morphName(keys[e]);
      return attr;
    });
    m.geometry.morphTargetsRelative = true;
    m.updateMorphTargets();
    const idx = m.morphTargetDictionary[morphName(o.expression)];
    if (idx !== undefined) m.morphTargetInfluences[idx] = +o.expressionAmount;
  }
  body.parent.userData.expressions = Object.fromEntries(keys.map((k2) => [morphName(k2), EXPRESSIONS[k2]?.label || o.customExpressions?.[k2]?.label || k2]));
}

/**
 * MakeHuman est modélisé bras écartés (pose en A) : dans chaque clip, les bras sont d'abord
 * ramenés le long du corps comme chez le mannequin, puis le mouvement du clip s'applique.
 */
function lowerArms(clips, delta) {
  const off = { BrasG: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -delta), BrasD: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), delta) };
  const q = new THREE.Quaternion();
  for (const clip of clips) {
    for (const bone of Object.keys(off)) {
      let track = clip.tracks.find((tr) => tr.name === `${bone}.quaternion`);
      if (!track) {
        track = new THREE.QuaternionKeyframeTrack(`${bone}.quaternion`, [0, clip.duration], [0, 0, 0, 1, 0, 0, 0, 1]);
        clip.tracks.push(track);
      }
      for (let k = 0; k < track.values.length; k += 4) {
        q.fromArray(track.values, k).premultiply(off[bone]).toArray(track.values, k);
      }
    }
  }
  return clips;
}
