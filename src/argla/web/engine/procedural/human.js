// Générateur procédural d'humains génériques (personne fictive, ne représente aucune personne réelle).
//
// Corps construit en code : tronc tourné (profil réglable selon la morphologie), membres en tubes,
// mains et pieds, tête avec traits du visage simples, cheveux et vêtements. Proportions classiques
// (environ 7,5 têtes). Repère glTF : pieds à y = 0, regard vers +Z, mètres. Pose de repos (bras
// légèrement écartés), compatible avec l'éditeur de matériaux et la peinture.

import * as THREE from "three";

export const HUMAN_DEFAULTS = {
  height: 1.72,
  morph: 0.5,        // 0 : carrure masculine · 1 : silhouette féminine
  build: 1,          // corpulence (0,8 mince → 1,4 forte)
  skin: "#c99a7a",
  hair: "#3a2a1e",
  hairStyle: "court",
  eyes: "#4a6b3a",
  outfit: "tunique",
  top: "#6b4b8a",
  bottom: "#2f3440",
  shoes: "#2a1f18",
  seed: 1,
};

export const HUMAN_FIELDS = [
  { key: "height", label: "Taille", type: "range", min: 1.2, max: 2.1, step: 0.01, unit: "m" },
  { key: "morph", label: "Morphologie", type: "range", min: 0, max: 1, step: 0.05, hint: "carrure ↔ hanches" },
  { key: "build", label: "Corpulence", type: "range", min: 0.8, max: 1.4, step: 0.05 },
  { key: "skin", label: "Peau", type: "color", swatches: ["#f3d5c0", "#e2b896", "#c99a7a", "#a0704f", "#7a4f35", "#4e3122"] },
  { key: "hairStyle", label: "Coiffure", type: "select", options: { court: "Courte", long: "Longue", chignon: "Chignon", queue: "Queue de cheval", rase: "Rasée" } },
  { key: "hair", label: "Cheveux", type: "color" },
  { key: "eyes", label: "Yeux", type: "color" },
  { key: "outfit", label: "Tenue", type: "select", options: { tunique: "Tunique et pantalon", robe: "Robe longue", manteau: "Long manteau" } },
  { key: "top", label: "Haut", type: "color" },
  { key: "bottom", label: "Bas", type: "color" },
  { key: "shoes", label: "Chaussures", type: "color" },
];

const V = (x, y, z) => new THREE.Vector3(x, y, z);

/** Tube à rayon variable passant par des points (membres, cou, mèches). */
function tube(points, radii, material, radial = 16, segs = 32) {
  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal");
  const geo = new THREE.TubeGeometry(curve, segs, 1, radial, false);
  // TubeGeometry a un rayon constant : on le module anneau par anneau
  const pos = geo.attributes.position, n = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i <= segs; i++) {
    const t = i / segs, center = curve.getPointAt(t);
    const f = t * (radii.length - 1), k = Math.min(radii.length - 2, Math.floor(f));
    const r = THREE.MathUtils.lerp(radii[k], radii[k + 1], f - k);
    for (let j = 0; j <= radial; j++) {
      const idx = i * (radial + 1) + j;
      c.fromBufferAttribute(pos, idx);
      n.subVectors(c, center).normalize();
      pos.setXYZ(idx, center.x + n.x * r, center.y + n.y * r, center.z + n.z * r);
    }
  }
  geo.computeVertexNormals();
  const g = new THREE.Group();
  g.add(new THREE.Mesh(geo, material));
  for (const [p, r] of [[points[0], radii[0]], [points.at(-1), radii.at(-1)]]) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(r, radial, 10), material);
    s.position.copy(p);
    g.add(s);
  }
  return g;
}

/** Volume de révolution à section elliptique (tronc, jupe) : profil [[y, rayon], …]. */
function lathe(profile, material, depthRatio = 0.72, segments = 40) {
  // profil rangé de bas en haut : les faces regardent vers l'extérieur
  const pts = [...profile].sort((a, b) => a[0] - b[0]);
  const geo = new THREE.LatheGeometry(pts.map(([y, r]) => new THREE.Vector2(r, y)), segments);
  geo.scale(1, 1, depthRatio);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, material);
}

function ellipsoid(rx, ry, rz, material, x, y, z, seg = 24) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, seg, Math.round(seg * 0.7)), material);
  m.scale.set(rx, ry, rz);
  m.position.set(x, y, z);
  return m;
}

export function buildHuman(options = {}) {
  const o = { ...HUMAN_DEFAULTS, ...options };
  const root = new THREE.Group();
  root.name = "humain";
  const body = new THREE.Group();
  root.add(body);

  const mat = (name, color, rough = 0.6, extra = {}) => Object.assign(new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0, ...extra }), { name });
  const M = {
    skin: mat("Peau", o.skin, 0.55),
    hair: mat("Cheveux", o.hair, 0.5),
    eyeWhite: mat("Blanc des yeux", "#f2efe8", 0.3),
    iris: mat("Yeux", o.eyes, 0.2),
    lips: mat("Lèvres", new THREE.Color(o.skin).lerp(new THREE.Color("#a0404a"), 0.45), 0.45),
    top: mat("Haut", o.top, 0.8),
    bottom: mat("Bas", o.bottom, 0.85),
    shoes: mat("Chaussures", o.shoes, 0.5),
  };

  // Construit pour une taille de référence 1,72 m, mis à l'échelle à la fin.
  const m = o.morph, b = o.build;
  const shoulder = THREE.MathUtils.lerp(0.205, 0.175, m) * b;  // demi-largeur d'épaules
  const waist = THREE.MathUtils.lerp(0.14, 0.12, m) * b;
  const hip = THREE.MathUtils.lerp(0.15, 0.175, m) * b;
  const chest = THREE.MathUtils.lerp(0.17, 0.16, m) * b;
  const limbK = THREE.MathUtils.lerp(1.05, 0.92, m) * Math.sqrt(b);

  // Chaque pièce est rattachée à un os (userData.bone) : le corps est un mannequin articulé,
  // les boules aux extrémités des membres font les articulations.
  const put = (obj, bone) => { obj.userData.bone = bone; body.add(obj); return obj; };

  // ------------------------------------------------------------- tronc (bassin + buste)
  const torsoMat = M.top;
  put(lathe([[0.86, 0.001], [0.87, hip * 0.9], [0.93, hip], [1.0, hip * 0.97], [1.06, waist * 1.02], [1.11, waist]], torsoMat, 0.62), "Hanches");
  put(lathe([[1.05, waist * 0.98], [1.1, waist], [1.2, chest * 0.95], [1.3, chest], [1.38, shoulder * 0.86], [1.42, shoulder * 0.62], [1.45, 0.07], [1.46, 0.001]], torsoMat, 0.62), "Torse");
  if (m > 0.55) { // poitrine discrète, fondue dans le tronc (elle dépasse de quelques millimètres)
    const s = (m - 0.55) / 0.45;
    for (const sx of [-1, 1]) put(ellipsoid(0.05, 0.042, 0.02 + 0.008 * s, torsoMat, 0.06 * sx, 1.26, 0.075 * b), "Torse");
  }
  put(tube([V(0, 1.43, 0), V(0, 1.5, 0.01)], [0.055 * limbK, 0.05 * limbK], M.skin), "Tete"); // cou

  // ------------------------------------------------------------- jambes (cuisse, jambe, pied)
  const legMat = o.outfit === "robe" ? M.skin : M.bottom;
  const joints = {};
  for (const s of [-1, 1]) {
    const side = s < 0 ? "D" : "G"; // le personnage regarde vers +Z : sa droite est du côté -X
    const hx = (hip - 0.06) * s;
    const hipJ = V(hx, 0.9, 0), knee = V(hx * 0.95, 0.5, 0.01), ankle = V(hx * 0.85, 0.09, -0.01);
    Object.assign(joints, { [`Cuisse${side}`]: hipJ, [`Jambe${side}`]: knee, [`Pied${side}`]: ankle });
    put(tube([hipJ, knee], [0.085 * limbK * b, 0.058 * limbK], legMat, 18, 20), `Cuisse${side}`);
    put(tube([knee, ankle], [0.055 * limbK, 0.04 * limbK], legMat, 16, 20), `Jambe${side}`);
    put(ellipsoid(0.048, 0.04, 0.12, M.shoes, hx * 0.85, 0.04, 0.04), `Pied${side}`);
  }

  // ------------------------------------------------------------- bras (bras, avant-bras, main)
  const armMat = o.outfit === "robe" && m > 0.5 ? M.skin : M.top;
  for (const s of [-1, 1]) {
    const side = s < 0 ? "D" : "G";
    const sh = V(shoulder * 0.92 * s, 1.39, 0);
    const el = V((shoulder + 0.07) * s, 1.12, -0.02);
    const wr = V((shoulder + 0.11) * s, 0.86, 0.03);
    Object.assign(joints, { [`Bras${side}`]: sh, [`AvantBras${side}`]: el, [`Main${side}`]: wr });
    put(tube([sh, el], [0.05 * limbK * b, 0.038 * limbK], armMat, 14, 16), `Bras${side}`);
    put(tube([el, wr], [0.037 * limbK, 0.028 * limbK], armMat, 14, 16), `AvantBras${side}`);
    const hand = new THREE.Group();
    hand.position.copy(wr).add(V(0.005 * s, -0.07, 0.005));
    hand.add(ellipsoid(0.026, 0.07, 0.04, M.skin, 0, 0, 0, 16));
    hand.add(ellipsoid(0.012, 0.035, 0.012, M.skin, 0.0, 0.01, 0.04, 10));
    hand.rotation.z = 0.08 * s;
    put(hand, `Main${side}`);
    if (armMat === M.top) put(tube([wr.clone().add(V(0, 0.03, 0)), wr.clone().add(V(0, -0.01, 0))], [0.034, 0.034], M.top), `AvantBras${side}`); // poignet de manche
  }

  // ------------------------------------------------------------- tenue
  if (o.outfit === "robe") {
    put(lathe([[1.08, waist * 1.02], [0.95, hip * 1.05], [0.6, hip * 1.3], [0.25, hip * 1.55], [0.06, hip * 1.65], [0.05, 0.001]], M.bottom, 0.8), "Hanches");
  } else if (o.outfit === "manteau") {
    put(lathe([[1.1, waist * 1.12], [0.95, hip * 1.12], [0.6, hip * 1.32], [0.38, hip * 1.45], [0.37, 0.001]], M.top, 0.82), "Hanches");
    put(lathe([[1.45, 0.075], [1.48, 0.095], [1.44, 0.11]], M.top, 0.9), "Torse"); // col
  }

  // ------------------------------------------------------------- tête
  const head = new THREE.Group();
  head.position.set(0, 1.62, 0.01);
  put(head, "Tete");
  const hd = (rx, ry, rz, mt, x, y, z, seg) => { const e = ellipsoid(rx, ry, rz, mt, x, y, z, seg); head.add(e); return e; };
  hd(0.082, 0.108, 0.095, M.skin, 0, 0, 0, 32);              // crâne
  hd(0.066, 0.06, 0.072, M.skin, 0, -0.048, 0.01, 24);        // mâchoire
  const nose = hd(0.012, 0.025, 0.018, M.skin, 0, -0.012, 0.094, 12);
  nose.rotation.x = -0.25;
  for (const s of [-1, 1]) {
    hd(0.016, 0.011, 0.008, M.eyeWhite, 0.032 * s, 0.012, 0.083, 14);
    hd(0.007, 0.007, 0.004, M.iris, 0.032 * s, 0.012, 0.09, 10);
    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.005, 0.008), M.hair);
    brow.position.set(0.033 * s, 0.032, 0.089);
    brow.rotation.z = -0.12 * s;
    head.add(brow);
    hd(0.012, 0.025, 0.01, M.skin, 0.083 * s, 0.0, 0.0, 10);  // oreilles
  }
  const lips = new THREE.Mesh(new THREE.TorusGeometry(0.016, 0.005, 6, 20, Math.PI), M.lips);
  lips.position.set(0, -0.052, 0.084);
  lips.rotation.z = Math.PI;
  lips.scale.set(1, 0.45, 1);
  head.add(lips);

  // ------------------------------------------------------------- cheveux
  if (o.hairStyle !== "rase") {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20, 0, Math.PI * 2, 0, Math.PI * 0.55), M.hair);
    cap.scale.set(0.088, 0.115, 0.1);
    cap.position.set(0, 0.008, -0.006);
    cap.rotation.x = -0.25;
    head.add(cap);
    const backHair = hd(0.084, 0.09, 0.07, M.hair, 0, -0.01, -0.035, 24); // nuque
    backHair.scale.z *= 1;
  } else {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20, 0, Math.PI * 2, 0, Math.PI * 0.5), Object.assign(M.hair.clone(), { name: "Cheveux", opacity: 1 }));
    cap.material.color.lerp(new THREE.Color(o.skin), 0.55);
    cap.scale.set(0.0835, 0.11, 0.0965);
    cap.rotation.x = -0.25;
    head.add(cap);
  }
  if (o.hairStyle === "long") {
    for (let k = 0; k < 9; k++) {
      const a = (k / 8 - 0.5) * 2.4, sx = Math.sin(a), cz = Math.cos(a);
      const start = V(sx * 0.085, 0.02, -cz * 0.08 - 0.01);
      head.add(tube([start, V(sx * 0.1, -0.12, -cz * 0.075 - 0.02), V(sx * 0.11, -0.25, -cz * 0.07 - 0.03)], [0.03, 0.028, 0.012], M.hair, 8, 16));
    }
  } else if (o.hairStyle === "chignon") {
    hd(0.05, 0.045, 0.045, M.hair, 0, 0.04, -0.105, 18);
  } else if (o.hairStyle === "queue") {
    hd(0.03, 0.03, 0.03, M.hair, 0, 0.02, -0.1, 14);
    head.add(tube([V(0, 0.02, -0.11), V(0, -0.08, -0.14), V(0, -0.22, -0.13)], [0.026, 0.022, 0.008], M.hair, 10, 20));
  }

  // ------------------------------------------------------------- squelette
  // Os (nœuds nommés) aux articulations ; chaque pièce passe sous son os en gardant sa place.
  const rig = {
    Hanches: [null, V(0, 0.95, 0)], Torse: ["Hanches", V(0, 1.08, 0)], Tete: ["Torse", V(0, 1.45, 0.005)],
    BrasG: ["Torse", joints.BrasG], AvantBrasG: ["BrasG", joints.AvantBrasG], MainG: ["AvantBrasG", joints.MainG],
    BrasD: ["Torse", joints.BrasD], AvantBrasD: ["BrasD", joints.AvantBrasD], MainD: ["AvantBrasD", joints.MainD],
    CuisseG: ["Hanches", joints.CuisseG], JambeG: ["CuisseG", joints.JambeG], PiedG: ["JambeG", joints.PiedG],
    CuisseD: ["Hanches", joints.CuisseD], JambeD: ["CuisseD", joints.JambeD], PiedD: ["JambeD", joints.PiedD],
  };
  const bones = {};
  for (const [name, [parent, at]] of Object.entries(rig)) {
    const bone = new THREE.Bone();
    bone.name = name;
    const parentPos = parent ? rig[parent][1] : V(0, 0, 0);
    bone.position.copy(at).sub(parentPos);
    (parent ? bones[parent] : body).add(bone);
    bones[name] = bone;
  }
  body.updateMatrixWorld(true);
  for (const child of [...body.children]) {
    const b = child.userData.bone && bones[child.userData.bone];
    if (b) b.attach(child);
  }

  // ------------------------------------------------------------- échelle
  body.traverse((x) => { if (x.isMesh) { x.castShadow = true; x.receiveShadow = true; } });
  body.scale.setScalar(o.height / 1.73);
  root.animations = humanClips(bones.Hanches.position.y);
  return root;
}

// ------------------------------------------------------------------ animations
// Rotations en radians autour des axes locaux des os (au repos : aucune rotation).
// Le personnage regarde vers +Z : une rotation négative autour de X lance un membre vers l'avant.
const quat = new THREE.Quaternion(), eul = new THREE.Euler();

function rotTrack(bone, times, eulers) {
  const values = [];
  for (const [x, y, z] of eulers) { quat.setFromEuler(eul.set(x, y, z)); values.push(quat.x, quat.y, quat.z, quat.w); }
  return new THREE.QuaternionKeyframeTrack(`${bone}.quaternion`, times, values);
}

/** Cycle : une valeur par instant (fractions de la durée), réparties en x/y/z. */
function cycle(bone, T, keys, axis = "x") {
  const times = keys.map((_, i) => (i / (keys.length - 1)) * T);
  const idx = { x: 0, y: 1, z: 2 }[axis];
  return rotTrack(bone, times, keys.map((v) => { const e = [0, 0, 0]; e[idx] = v; return e; }));
}

function bob(T, y0, amp) {
  const times = [0, 0.25, 0.5, 0.75, 1].map((f) => f * T);
  return new THREE.VectorKeyframeTrack("Hanches.position", times, [0, y0, 0, 0, y0 + amp, 0, 0, y0, 0, 0, y0 + amp, 0, 0, y0, 0]);
}

/** Marche ou course : jambes et bras en opposition, genoux pliés pendant le passage du pied. */
function gait(name, T, thigh, knee, arm, fore, lean, amp, y0) {
  const leg = (s) => {
    const th = s ? [thigh, 0, -thigh, 0, thigh] : [-thigh, 0, thigh, 0, -thigh];
    const kn = s ? [knee[2], knee[3], knee[0], knee[1], knee[2]] : [knee[0], knee[1], knee[2], knee[3], knee[0]];
    return [th, kn, th.map((v, i) => -(v + kn[i]) * 0.7)];
  };
  const [thG, knG, ftG] = leg(0), [thD, knD, ftD] = leg(1);
  return new THREE.AnimationClip(name, T, [
    cycle("CuisseG", T, thG), cycle("JambeG", T, knG), cycle("PiedG", T, ftG),
    cycle("CuisseD", T, thD), cycle("JambeD", T, knD), cycle("PiedD", T, ftD),
    cycle("BrasG", T, thD.map((v) => v * arm)), cycle("BrasD", T, thG.map((v) => v * arm)),
    cycle("AvantBrasG", T, [fore, fore, fore, fore, fore]), cycle("AvantBrasD", T, [fore, fore, fore, fore, fore]),
    rotTrack("Torse", [0, T / 2, T], [[lean, 0.07, 0], [lean, -0.07, 0], [lean, 0.07, 0]]),
    rotTrack("Hanches", [0, T / 2, T], [[0, -0.08, 0], [0, 0.08, 0], [0, -0.08, 0]]),
    bob(T, y0, amp),
  ]);
}

/** `armDelta` : différence d'écartement des bras au repos (radians) par rapport au mannequin. */
export function humanClips(y0, armDelta = 0) {
  const marche = gait("Marche", 1.1, 0.42, [0.12, 0.15, 0.2, 0.95], 0.8, -0.25, 0.03, 0.025, y0);
  const course = gait("Course", 0.7, 0.75, [0.3, 0.45, 0.7, 1.7], 1.0, -1.3, 0.18, 0.05, y0);
  const attente = new THREE.AnimationClip("Attente", 3, [
    rotTrack("Torse", [0, 1.5, 3], [[0, 0, 0], [0.03, 0, 0], [0, 0, 0]]),
    rotTrack("Tete", [0, 1, 2, 3], [[0, 0, 0], [0.02, 0.12, 0], [0.02, -0.1, 0], [0, 0, 0]]),
    rotTrack("BrasG", [0, 1.5, 3], [[0, 0, 0], [0, 0, 0.04], [0, 0, 0]]),
    rotTrack("BrasD", [0, 1.5, 3], [[0, 0, 0], [0, 0, -0.04], [0, 0, 0]]),
    new THREE.VectorKeyframeTrack("Hanches.position", [0, 1.5, 3], [0, y0, 0, 0, y0 - 0.006, 0, 0, y0, 0]),
  ]);
  // salut de la main droite : bras levé sur le côté, avant-bras qui oscille
  const up = [0, -2.5 + armDelta, 0.0], wav = (a) => [-0.2, 0, a];
  const salut = new THREE.AnimationClip("Salut", 2, [
    rotTrack("BrasD", [0, 0.35, 1.65, 2], [[0, 0, 0], [up[0], 0, up[1]], [up[0], 0, up[1]], [0, 0, 0]]),
    rotTrack("AvantBrasD", [0, 0.35, 0.6, 0.85, 1.1, 1.35, 1.65, 2], [[0, 0, 0], wav(-0.5), wav(0.2), wav(-0.5), wav(0.2), wav(-0.5), wav(-0.3), [0, 0, 0]]),
    rotTrack("Tete", [0, 0.4, 1.6, 2], [[0, 0, 0], [0, -0.15, 0.05], [0, -0.15, 0.05], [0, 0, 0]]),
    rotTrack("Torse", [0, 0.4, 1.6, 2], [[0, 0, 0], [0, 0, 0.04], [0, 0, 0.04], [0, 0, 0]]),
  ]);
  return [attente, marche, course, salut];
}
