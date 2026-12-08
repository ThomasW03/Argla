// Animations faites à la main (page « Poses et animations ») : une animation est une suite de
// poses clés ; chaque clé donne, pour chaque os, sa rotation relative à la pose de repos du
// modèle (quaternion « delta ») et un décalage du bassin. Stocker des deltas plutôt que des
// rotations absolues permet de réappliquer l'animation à un personnage reconstruit avec une
// autre morphologie (page de création) sans la casser.
//
// Format (asset.custom_clips) : { nom: { duration, loop, keys: [{ t, q: { os: [x,y,z,w] }, p: [x,y,z], m: { expr_x: poids } }] } }
// `m` (facultatif) : poids des expressions du visage (formes « expr_* » des humains réalistes).

import * as THREE from "three";

/** Noms lisibles des os des humains d'Argla (les autres squelettes gardent leurs noms). */
export const BONE_LABELS = {
  Hanches: "Bassin", Torse: "Buste", Tete: "Tête",
  BrasG: "Bras gauche", AvantBrasG: "Avant-bras gauche", MainG: "Main gauche",
  BrasD: "Bras droit", AvantBrasD: "Avant-bras droit", MainD: "Main droite",
  CuisseG: "Cuisse gauche", JambeG: "Jambe gauche", PiedG: "Pied gauche",
  CuisseD: "Cuisse droite", JambeD: "Jambe droite", PiedD: "Pied droit",
};

/** Os symétrique (G <-> D, Left <-> Right), ou null. */
export function mirrorName(name) {
  const swaps = [[/G$/, "D"], [/D$/, "G"], [/Left/, "Right"], [/Right/, "Left"], [/_L$/, "_R"], [/_R$/, "_L"], [/\.L$/, ".R"], [/\.R$/, ".L"]];
  for (const [re, to] of swaps) if (re.test(name)) return name.replace(re, to);
  return null;
}

/** Squelette d'un modèle : os par nom, rotations et position de repos, os racine (bassin). */
export function rigOf(root) {
  const bones = {};
  root.traverse((o) => { if (o.isBone && !bones[o.name]) bones[o.name] = o; });
  const names = Object.keys(bones);
  const hips = bones.Hanches ? "Hanches" : names.find((n) => !bones[n].parent?.isBone) || names[0];
  const rest = Object.fromEntries(names.map((n) => [n, bones[n].quaternion.clone()]));
  // maillages portant des expressions (formes « expr_* »), et liste des expressions
  const morphMeshes = [];
  root.traverse((o) => { if (o.isMesh && o.morphTargetDictionary && Object.keys(o.morphTargetDictionary).some((k) => k.startsWith("expr_"))) morphMeshes.push(o); });
  const exprs = [...new Set(morphMeshes.flatMap((m) => Object.keys(m.morphTargetDictionary).filter((k) => k.startsWith("expr_"))))];
  return { bones, names, hips, rest, hipsRest: hips ? bones[hips].position.clone() : new THREE.Vector3(), morphMeshes, exprs };
}

/** Règle les expressions du visage : { expr_x: poids } (les autres reviennent à 0). */
export function applyFace(rig, m = {}) {
  for (const mesh of rig.morphMeshes || []) {
    for (const [k, i] of Object.entries(mesh.morphTargetDictionary)) if (k.startsWith("expr_")) mesh.morphTargetInfluences[i] = +m[k] || 0;
  }
}

/** Remet le squelette en pose de repos. */
export function restPose(rig) {
  for (const n of rig.names) rig.bones[n].quaternion.copy(rig.rest[n]);
  if (rig.hips) rig.bones[rig.hips].position.copy(rig.hipsRest);
}

/** Pose actuelle du squelette, en deltas par rapport au repos (une clé sans son temps). */
export function capture(rig) {
  const q = {};
  const inv = new THREE.Quaternion();
  for (const n of rig.names) {
    inv.copy(rig.rest[n]).invert();
    const d = inv.multiply(rig.bones[n].quaternion);
    if (Math.abs(d.w) < 0.99999) q[n] = d.toArray().map((v) => +v.toFixed(5));
  }
  const p = rig.hips ? rig.bones[rig.hips].position.clone().sub(rig.hipsRest).toArray().map((v) => +v.toFixed(4)) : [0, 0, 0];
  return { q, p };
}

const ID = [0, 0, 0, 1];
const smooth = (u) => u * u * (3 - 2 * u);

/**
 * Pose interpolée à l'instant t : { q: { os: Quaternion delta }, p: Vector3 }. Interpolation
 * douce entre clés ; en boucle, la dernière clé revient vers la première à la fin.
 */
export function sample(clip, t, names) {
  const keys = [...(clip.keys || [])].sort((a, b) => a.t - b.t);
  const out = { q: {}, p: new THREE.Vector3(), m: {} };
  if (!keys.length) { for (const n of names) out.q[n] = new THREE.Quaternion(); return out; }
  const D = Math.max(0.05, clip.duration || 1);
  let a, b, u;
  if (keys.length === 1) { a = b = keys[0]; u = 0; }
  else if (t <= keys[0].t) {
    if (clip.loop) { a = keys.at(-1); b = keys[0]; const span = keys[0].t + D - a.t; u = span > 0 ? (t + D - a.t) / span : 0; }
    else { a = b = keys[0]; u = 0; }
  } else if (t >= keys.at(-1).t) {
    if (clip.loop) { a = keys.at(-1); b = keys[0]; const span = keys[0].t + D - a.t; u = span > 0 ? (t - a.t) / span : 0; }
    else { a = b = keys.at(-1); u = 0; }
  } else {
    const i = keys.findIndex((k) => k.t > t);
    a = keys[i - 1]; b = keys[i]; u = (t - a.t) / (b.t - a.t);
  }
  u = smooth(Math.min(1, Math.max(0, u)));
  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
  for (const n of names) {
    qa.fromArray(a.q?.[n] || ID); qb.fromArray(b.q?.[n] || ID);
    out.q[n] = qa.clone().slerp(qb, u);
  }
  out.p.fromArray(a.p || [0, 0, 0]).lerp(new THREE.Vector3().fromArray(b.p || [0, 0, 0]), u);
  for (const k of new Set([...Object.keys(a.m || {}), ...Object.keys(b.m || {})])) {
    const w = (+a.m?.[k] || 0) * (1 - u) + (+b.m?.[k] || 0) * u;
    if (w > 1e-4) out.m[k] = w;
  }
  return out;
}

/** Applique une pose échantillonnée au squelette (repos × delta). */
export function applyPose(rig, pose) {
  for (const n of rig.names) rig.bones[n].quaternion.copy(rig.rest[n]).multiply(pose.q[n] || new THREE.Quaternion());
  if (rig.hips) rig.bones[rig.hips].position.copy(rig.hipsRest).add(pose.p);
  if (pose.m) applyFace(rig, pose.m);
}

/** Convertit une animation faite à la main en AnimationClip three.js (échantillonnée, `fps`). */
export function buildClip(name, clip, rig, fps = 30) {
  const D = Math.max(0.05, clip.duration || 1);
  const frames = Math.max(2, Math.round(D * fps) + 1);
  const times = Float32Array.from({ length: frames }, (_, i) => (i / (frames - 1)) * D);
  const quats = Object.fromEntries(rig.names.map((n) => [n, new Float32Array(frames * 4)]));
  const pos = new Float32Array(frames * 3);
  const q = new THREE.Quaternion();
  times.forEach((t, i) => {
    const pose = sample(clip, t, rig.names);
    for (const n of rig.names) q.copy(rig.rest[n]).multiply(pose.q[n]).toArray(quats[n], i * 4);
    rig.hipsRest.clone().add(pose.p).toArray(pos, i * 3);
  });
  const tracks = rig.names.map((n) => new THREE.QuaternionKeyframeTrack(`${rig.bones[n].name}.quaternion`, times, quats[n]));
  if (rig.hips) tracks.push(new THREE.VectorKeyframeTrack(`${rig.bones[rig.hips].name}.position`, times, pos));
  // expressions : une piste de poids par maillage et par expression utilisée
  const used = [...new Set((clip.keys || []).flatMap((k) => Object.keys(k.m || {})))];
  if (used.length) {
    const weights = Object.fromEntries(used.map((e) => [e, new Float32Array(frames)]));
    times.forEach((t, i) => { const m = sample(clip, t, []).m; for (const e of used) weights[e][i] = m[e] || 0; });
    for (const mesh of rig.morphMeshes || []) for (const e of used) {
      if (mesh.morphTargetDictionary[e] !== undefined) tracks.push(new THREE.NumberKeyframeTrack(`${mesh.name}.morphTargetInfluences[${e}]`, times, weights[e]));
    }
  }
  return new THREE.AnimationClip(name, D, tracks);
}

/**
 * Ajoute à `root.animations` les animations faites à la main (remplace celles du même nom).
 * Le squelette doit être en pose de repos (c'est le cas d'un modèle juste construit ou chargé).
 */
export function appendCustomClips(root, custom = {}) {
  const names = Object.keys(custom || {});
  if (!names.length) return root;
  const rig = rigOf(root);
  root.animations = (root.animations || []).filter((c) => !names.includes(c.name));
  for (const n of names) root.animations.push(buildClip(n, custom[n], rig));
  return root;
}
