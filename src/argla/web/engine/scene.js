// Format de scène du moteur Argla, partagé par le rendu 2D et (bientôt) le rendu 3D.
//
// Tout est en coordonnées MONDE (mètres) : le sol est le plan y = 0, la caméra est à
// `camera.height` mètres, regarde vers +z. Une entité est posée au sol en (x, z),
// mesure `height` mètres et peut être surélevée de `lift` mètres (objet tenu en main).
// Le rendu 2D projette ces positions avec une caméra sténopé ; le rendu 3D utilisera
// exactement les mêmes nombres.

export const LIGHT_PRESETS = {
  jour:       { color: "#fff3df", intensity: 1.0,  azimuth: 35,  elevation: 50, ambient: "#9fb3c8", fog: "#c9d6e3", density: 0.012, grade: "neutre" },
  aube:       { color: "#ffc99c", intensity: 0.95, azimuth: 60,  elevation: 14, ambient: "#8c8fb8", fog: "#e9c8b6", density: 0.035, grade: "chaud" },
  crepuscule: { color: "#ff9858", intensity: 1.0,  azimuth: 150, elevation: 7,  ambient: "#6a5a8a", fog: "#d98b6c", density: 0.04,  grade: "cinema" },
  nuit:       { color: "#a8bcff", intensity: 0.55, azimuth: 30,  elevation: 40, ambient: "#1e2645", fog: "#1b2340", density: 0.05,  grade: "nuit" },
  interieur:  { color: "#ffd9a8", intensity: 0.9,  azimuth: 20,  elevation: 60, ambient: "#6b5a4a", fog: "#2a2018", density: 0.0,   grade: "chaud" },
  orage:      { color: "#c8d4e0", intensity: 0.6,  azimuth: 0,   elevation: 70, ambient: "#4a5560", fog: "#7d8890", density: 0.06,  grade: "froid" },
};

export const GRADES = ["neutre", "chaud", "froid", "cinema", "nuit", "reve", "sepia"];

export function defaults() {
  return {
    width: 1536,
    height: 1024,
    backdrop: null, // id d'un asset de type "decor"
    camera: { fov: 45, height: 1.6, horizon: 0.5 }, // fov vertical (degrés) ; horizon en fraction de la hauteur
    light: { preset: "jour", ...LIGHT_PRESETS.jour, autoAmbient: true },
    atmosphere: { fog: LIGHT_PRESETS.jour.fog, density: LIGHT_PRESETS.jour.density },
    lens: { focus: 6, aperture: 0 }, // aperture 0 = tout net
    post: { grade: "neutre", exposure: 1, contrast: 1.05, saturation: 1.05, bloom: 0.25, vignette: 0.35, grain: 0.035 },
    entities: [],
  };
}

/** Complète une scène venue du serveur avec les valeurs par défaut (sans écraser). */
export function normalize(scene) {
  const d = defaults();
  const s = { ...d, ...scene };
  for (const k of ["camera", "lens", "post"]) s[k] = { ...d[k], ...(scene[k] || {}) };
  const preset = LIGHT_PRESETS[scene.light?.preset] || LIGHT_PRESETS.jour;
  s.light = { ...d.light, ...preset, ...(scene.light || {}) };
  s.atmosphere = { fog: preset.fog, density: preset.density, ...(scene.atmosphere || {}) };
  if (!scene.post?.grade && preset.grade) s.post.grade = preset.grade;
  s.entities = (scene.entities || []).map((e, i) => ({ key: e.key || `e${i}-${Date.now()}`, x: 0, z: 5, height: 1.7, lift: 0, flip: false, ...e }));
  return s;
}

/** Applique un préréglage de lumière (lumière + brouillard + étalonnage). */
export function applyPreset(scene, name) {
  const p = LIGHT_PRESETS[name];
  if (!p) return;
  Object.assign(scene.light, p, { preset: name });
  scene.atmosphere.fog = p.fog;
  scene.atmosphere.density = p.density;
  scene.post.grade = p.grade;
}

// --------------------------------------------------------------- caméra
export function camera(scene, W = scene.width, H = scene.height) {
  const f = H / 2 / Math.tan(((scene.camera.fov * Math.PI) / 180) / 2);
  const horizon = scene.camera.horizon * H;
  const camH = scene.camera.height;
  return {
    W, H, f, horizon,
    /** monde (x, y, z) -> écran (sx, sy) ; null si derrière la caméra */
    project(x, y, z) {
      if (z <= 0.05) return null;
      return { x: W / 2 + (f * x) / z, y: horizon + (f * (camH - y)) / z };
    },
    /** taille à l'écran d'une longueur verticale `m` mètres à la profondeur z */
    size(m, z) {
      return (f * m) / z;
    },
    /** écran -> point du plan horizontal y = `y` (le sol par défaut) ; null au-dessus de l'horizon */
    unproject(sx, sy, y = 0) {
      const dy = sy - horizon;
      if (dy <= 0.5 || camH - y <= 0) return null;
      const z = (f * (camH - y)) / dy;
      return { x: ((sx - W / 2) * z) / f, z };
    },
  };
}

/** Direction (au sol) dans laquelle tombent les ombres, et leur longueur par mètre de hauteur. */
export function shadowVector(light) {
  const az = (light.azimuth * Math.PI) / 180; // 0 = lumière venant de la caméra, 90 = de la droite
  const el = Math.max(3, Math.min(89, light.elevation)) * (Math.PI / 180);
  const len = 1 / Math.tan(el);
  return { dx: -Math.sin(az) * len, dz: Math.cos(az) * len };
}
