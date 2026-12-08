// Postures prêtes à l'emploi pour les humains d'Argla (squelette à 15 os). Chaque posture donne,
// par os, une rotation relative au repos en degrés (Euler XYZ) et un
// décalage du bassin en mètres ; « m » règle une expression du visage si le modèle en a.
// Les angles sont exprimés dans les axes du corps (pas ceux de l'os, que la pose de repos peut
// avoir tournés) : le personnage regarde vers +Z ; X négatif avance un membre pendant (bras,
// cuisse), X positif penche la tête ou le buste en avant ; Z positif fait pivoter un membre vers
// +X (écarte le bras gauche, ramène le droit devant le corps). Ordre : Z, puis Y, puis X.
// Les postures enregistrées par l'utilisateur (bibliothèque « postures ») ont le même format que
// les clés d'animation : { q: { os: [x,y,z,w] }, p: [x,y,z], m: {...} }.

import * as THREE from "three";

export const POSTURES = {
  fier: {
    label: "Fier, mains sur les hanches",
    deg: { Torse: [-6, 0, 0], Tete: [-5, 0, 0], BrasG: [8, 0, 38], BrasD: [8, 0, -38], AvantBrasG: [0, 0, -105], AvantBrasD: [0, 0, 105], MainG: [0, 0, -15], MainD: [0, 0, 15] },
  },
  bras_croises: {
    label: "Bras croisés",
    deg: { BrasG: [-26, 0, 6], BrasD: [-34, 0, -6], AvantBrasG: [0, 0, -100], AvantBrasD: [0, 0, 100], Tete: [-4, 0, 0] },
  },
  timide: {
    label: "Timide",
    deg: { Tete: [18, -12, 6], Torse: [8, 0, 0], BrasG: [-10, 0, -4], BrasD: [-10, 0, 4], AvantBrasG: [-40, 0, -45], AvantBrasD: [-40, 0, 45], CuisseG: [0, 0, -4], CuisseD: [0, 0, 4] },
    m: { expr_timidite: 0.8 },
  },
  fatigue: {
    label: "Fatigué",
    deg: { Torse: [14, 0, 0], Tete: [22, 0, 0], BrasG: [4, 0, -2], BrasD: [4, 0, 2], JambeG: [8, 0, 0], JambeD: [8, 0, 0] },
    p: [0, -0.02, 0],
    m: { expr_tristesse: 0.5 },
  },
  pointer: {
    label: "Montrer du doigt",
    deg: { BrasD: [-72, 0, -6], AvantBrasD: [-5, 0, 0], Torse: [0, -12, 0], Tete: [0, -10, 0] },
    m: { expr_determination: 0.6 },
  },
  salut: {
    label: "Saluer de la main",
    deg: { BrasD: [0, 0, -120], AvantBrasD: [0, 0, -35], Tete: [0, -8, 4] },
    m: { expr_sourire: 0.9 },
  },
  reflechir: {
    label: "Réfléchir (main au menton)",
    deg: { BrasD: [-30, 0, -12], AvantBrasD: [-135, 0, 25], BrasG: [-15, 0, 4], AvantBrasG: [-80, 0, -40], Tete: [6, 10, 0] },
  },
  assis: {
    label: "Assis (sur une chaise)",
    deg: { CuisseG: [-88, 0, 4], CuisseD: [-88, 0, -4], JambeG: [88, 0, 0], JambeD: [88, 0, 0], BrasG: [-25, 0, 6], BrasD: [-25, 0, -6], AvantBrasG: [-40, 0, 0], AvantBrasD: [-40, 0, 0] },
    p: [0, -0.43, 0.02],
  },
  garde: {
    label: "En garde (combat)",
    deg: { Torse: [6, -20, 0], Tete: [0, 18, 0], BrasG: [-55, 0, 18], BrasD: [-40, 0, -22], AvantBrasG: [-105, 0, 0], AvantBrasD: [-120, 0, 0], CuisseG: [-18, 0, 6], CuisseD: [12, 0, -6], JambeG: [22, 0, 0], JambeD: [10, 0, 0] },
    p: [0, -0.05, 0],
    m: { expr_colere: 0.5 },
  },
};

/** Posture en clé d'animation (deltas en quaternions) pour les os présents dans `rig`. */
export function postureKey(def, rig) {
  if (def.q) return { q: { ...def.q }, p: [...(def.p || [0, 0, 0])], m: { ...(def.m || {}) } };
  // orientation de repos de chaque os dans le repère du corps (produit des repos de ses parents)
  const restWorld = (name) => {
    let q = new THREE.Quaternion(), b = rig.bones[name];
    while (b?.isBone) { q = rig.rest[b.name].clone().multiply(q); b = b.parent; }
    return q;
  };
  const q = {};
  for (const [bone, [x, y, z]] of Object.entries(def.deg || {})) {
    if (!rig.bones[bone]) continue;
    const r = THREE.MathUtils.degToRad;
    const body = new THREE.Quaternion().setFromEuler(new THREE.Euler(r(x), r(y), r(z), "XYZ"));
    const W = restWorld(bone);
    // rotation « corps » ramenée dans les axes de l'os : W⁻¹ · R · W
    q[bone] = W.clone().invert().multiply(body).multiply(W).toArray().map((v) => +v.toFixed(5));
  }
  // le décalage du bassin est donné en mètres « monde » : on le ramène à l'échelle du squelette
  const hips = rig.bones[rig.hips];
  const scale = hips?.parent ? new THREE.Vector3().setFromMatrixScale(hips.parent.matrixWorld).y || 1 : 1;
  const p = (def.p || [0, 0, 0]).map((v) => +(v / scale).toFixed(4));
  const m = Object.fromEntries(Object.entries(def.m || {}).filter(([k]) => rig.exprs?.includes(k)));
  return { q, p, m };
}
