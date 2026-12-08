// Animation de la scène dans le temps (images clés), à la manière de la feuille d'exposition de
// Blender : chaque entité peut porter des clés { t, x, z, height, lift, rotation } ; la caméra
// aussi ({ t, fov, height, horizon }). Entre deux clés, les valeurs sont interpolées (douce ou
// linéaire), la rotation par le plus court chemin.
//
// Principe d'édition : les propriétés « de base » d'une entité animée suivent toujours l'instant
// courant (applyTime) ; modifier l'entité écrit une clé à cet instant (autoKey), comme la saisie
// automatique de Blender. Les dialogues ({ t, d, who, text }) s'affichent pendant leur durée.

export const ENTITY_PROPS = ["x", "z", "height", "lift", "rotation"];
export const CAMERA_PROPS = ["fov", "height", "horizon"];
const EPS = 1e-4;

export function timelineOf(scene) {
  scene.timeline = { duration: 6, fps: 24, loop: true, ...(scene.timeline || {}) };
  return scene.timeline;
}

const smooth = (u) => u * u * (3 - 2 * u);
const lerpAngle = (a, b, u) => a + ((((b - a) % 360) + 540) % 360 - 180) * u;

/** Valeurs interpolées des clés à l'instant t (null s'il n'y a pas de clé). */
export function sample(keys, t, props, ease = "douce") {
  if (!keys?.length) return null;
  const pick = (k) => Object.fromEntries(props.filter((p) => k[p] !== undefined).map((p) => [p, k[p]]));
  if (t <= keys[0].t) return pick(keys[0]);
  const last = keys[keys.length - 1];
  if (t >= last.t) return pick(last);
  const i = keys.findIndex((k) => k.t > t);
  const a = keys[i - 1], b = keys[i];
  let u = (t - a.t) / Math.max(EPS, b.t - a.t);
  if ((b.ease || ease) === "douce") u = smooth(u);
  if ((b.ease || ease) === "palier") u = 0;
  const out = {};
  for (const p of props) {
    if (a[p] === undefined || b[p] === undefined) continue;
    out[p] = p === "rotation" ? lerpAngle(a[p], b[p], u) : a[p] + (b[p] - a[p]) * u;
  }
  return out;
}

/** Orientation (degrés, 0 = face caméra, 90 = vers la droite) dans le sens du déplacement. */
function heading(keys, t) {
  const a = sample(keys, t - 0.04, ["x", "z"]), b = sample(keys, t + 0.04, ["x", "z"]);
  if (!a || !b) return null;
  const vx = b.x - a.x, vz = b.z - a.z;
  if (Math.hypot(vx, vz) < 0.002) return null; // à l'arrêt : garder l'orientation précédente
  return ((Math.atan2(vx, -vz) * 180) / Math.PI + 360) % 360;
}

/** Met la scène (entités animées, caméra) dans l'état de l'instant t. */
export function applyTime(scene, t) {
  for (const e of scene.entities) {
    if (!e.keys?.length) continue;
    Object.assign(e, sample(e.keys, t, ENTITY_PROPS));
    if (e.followPath) {
      const h = heading(e.keys, t);
      if (h !== null) e.rotation = +h.toFixed(1);
    }
  }
  if (scene.cameraKeys?.length) Object.assign(scene.camera, sample(scene.cameraKeys, t, CAMERA_PROPS));
}

/**
 * Scène à dessiner à l'instant t : l'animation de chaque personnage avance avec le temps
 * (l'« instant » réglé dans l'inspecteur sert de départ). Copie légère : la scène éditée ne change pas.
 */
export function viewAt(scene, t) {
  if (!t) return scene;
  return {
    ...scene,
    entities: scene.entities.map((e) => (e.animation ? { ...e, animTime: (e.animTime || 0) + t * (e.animSpeed ?? 1) } : e)),
  };
}

function writeKey(list, t, values, fps) {
  const tol = 0.5 / fps;
  const k = list.find((x) => Math.abs(x.t - t) < tol);
  if (k) Object.assign(k, values);
  else list.push({ t: +t.toFixed(3), ...values });
  list.sort((a, b) => a.t - b.t);
}

const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +(+v).toFixed(4)]));

/** Pose une clé sur l'entité à l'instant t (valeurs actuelles). */
export function keyEntity(scene, e, t) {
  e.keys ||= [];
  writeKey(e.keys, t, round(Object.fromEntries(ENTITY_PROPS.map((p) => [p, e[p] ?? 0]))), timelineOf(scene).fps);
}

export function keyCamera(scene, t) {
  scene.cameraKeys ||= [];
  writeKey(scene.cameraKeys, t, round(Object.fromEntries(CAMERA_PROPS.map((p) => [p, scene.camera[p]]))), timelineOf(scene).fps);
}

/** Saisie automatique : si l'entité animée a été modifiée à l'instant t, la clé suit. */
export function autoKey(scene, t) {
  let wrote = false;
  const differs = (cur, ref) => ref && Object.keys(ref).some((p) => Math.abs((cur[p] ?? 0) - ref[p]) > 1e-3);
  for (const e of scene.entities) {
    if (!e.keys?.length) continue;
    const ref = sample(e.keys, t, ENTITY_PROPS);
    if (e.followPath) delete ref.rotation; // orientation calculée, pas saisie
    if (differs(e, ref)) { keyEntity(scene, e, t); wrote = true; }
  }
  if (scene.cameraKeys?.length && differs(scene.camera, sample(scene.cameraKeys, t, CAMERA_PROPS))) {
    keyCamera(scene, t);
    wrote = true;
  }
  return wrote;
}

export function removeKey(list, t, fps) {
  const tol = 0.5 / fps;
  const i = list?.findIndex((k) => Math.abs(k.t - t) < tol) ?? -1;
  if (i >= 0) list.splice(i, 1);
  return i >= 0;
}

/** Instants de toutes les clés de la scène (pour sauter d'une clé à l'autre). */
export function allKeyTimes(scene, onlyKey = null) {
  const ts = new Set();
  for (const e of scene.entities) if (!onlyKey || e.key === onlyKey) for (const k of e.keys || []) ts.add(k.t);
  if (!onlyKey) for (const k of scene.cameraKeys || []) ts.add(k.t);
  return [...ts].sort((a, b) => a - b);
}

/** Dialogues visibles à l'instant t (sans timeline : ceux qui commencent à 0). */
export function linesAt(scene, t) {
  return (scene.lines || []).filter((l) => t >= l.t - EPS && t < l.t + (l.d || 3));
}

/** Durée utile : la dernière clé ou réplique, au moins la durée réglée. */
export function contentEnd(scene) {
  let end = 0;
  for (const e of scene.entities) for (const k of e.keys || []) end = Math.max(end, k.t);
  for (const k of scene.cameraKeys || []) end = Math.max(end, k.t);
  for (const l of scene.lines || []) end = Math.max(end, l.t + (l.d || 3));
  return end;
}
