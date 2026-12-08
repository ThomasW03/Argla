// Générateur procédural de dragon oriental (design original d'Argla).
//
// Le modèle est construit entièrement en code : un corps serpentin (tube à rayon variable le
// long d'une colonne vertébrale), quatre pattes griffues, une tête à mâchoire ouverte avec
// crocs, moustaches, cornes, crinière et couronne, une armure de poitrail, et des rochers
// sous les pattes arrière. Repère glTF : pieds à y = 0, le dragon regarde vers +Z, en mètres.
//
// buildDragon(options) -> THREE.Group, exportable en .glb.

import * as THREE from "three";

export const DRAGON_DEFAULTS = {
  scales: "#160f2c",     // dos
  belly: "#6f5f98",      // ventre
  scalesLight: "#3f2d80",
  armor: "#c9cdd4",      // argent
  gold: "#d8a93f",
  gem: "#e0287a",
  mane: "#f1eef7",
  horns: "#6f6d64",
  eyes: "#ff3d7a",
  rock: "#6e6f6a",
  height: 6,
  base: false,           // socle de figurine
  seed: 7,
};

// ------------------------------------------------------------------ outils
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

const V = (x, y, z) => new THREE.Vector3(x, y, z);

/** Tube à rayon variable le long d'une courbe, avec UV (u = longueur, v = tour) et couleurs par sommet. */
function variableTube(curve, radiusAt, { segments = 160, radial = 20, flatten = 1, color = null, bellyRef = V(0, -0.6, 1), capEnd = true } = {}) {
  const frames = curve.computeFrenetFrames(segments, false);
  const pos = [], nrm = [], uv = [], col = [], idx = [];
  const length = curve.getLength();
  const c = new THREE.Color();
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const p = curve.getPointAt(t);
    const T = curve.getTangentAt(t).normalize();
    // axe « ventre » : la référence projetée dans le plan de la section
    const b1 = bellyRef.clone().sub(T.clone().multiplyScalar(bellyRef.dot(T)));
    if (b1.lengthSq() < 1e-6) b1.copy(frames.normals[i]);
    b1.normalize();
    const b2 = new THREE.Vector3().crossVectors(T, b1).normalize();
    const r = radiusAt(t);
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const n = b1.clone().multiplyScalar(Math.cos(a)).add(b2.clone().multiplyScalar(Math.sin(a) * flatten)).normalize();
      const off = b1.clone().multiplyScalar(Math.cos(a) * r).add(b2.clone().multiplyScalar(Math.sin(a) * r * flatten));
      pos.push(p.x + off.x, p.y + off.y, p.z + off.z);
      nrm.push(n.x, n.y, n.z);
      uv.push((t * length) / 1.5, j / radial); // u : 1 unité = 1,5 m de long ; v : un tour
      if (color) { color(t, Math.cos(a), c); col.push(c.r, c.g, c.b); }
    }
  }
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j, b = a + radial + 1;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  if (color) g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}

/** Membre : tube passant par des articulations, rayon interpolé, bouts arrondis. */
function limb(points, radii, material, radial = 14) {
  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal");
  const g = variableTube(curve, (t) => {
    const f = t * (radii.length - 1), i = Math.min(radii.length - 2, Math.floor(f));
    return THREE.MathUtils.lerp(radii[i], radii[i + 1], f - i);
  }, { segments: 40, radial, bellyRef: V(0, 0, 1) });
  const group = new THREE.Group();
  group.add(new THREE.Mesh(g, material));
  for (const [p, r] of [[points[0], radii[0]], [points[points.length - 1], radii[radii.length - 1]]]) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(r, radial, 10), material);
    s.position.copy(p);
    group.add(s);
  }
  return group;
}

/** Corne / griffe / croc : cône courbé (tube qui s'affine jusqu'à une pointe). */
function hornCurve(points, r0, material, radial = 10) {
  const curve = new THREE.CatmullRomCurve3(points);
  const g = variableTube(curve, (t) => r0 * Math.pow(1 - t, 0.85) + 0.002, { segments: 24, radial, bellyRef: V(0, 1, 0) });
  const m = new THREE.Mesh(g, material);
  const cap = new THREE.Mesh(new THREE.SphereGeometry(r0, radial, 8), material);
  cap.position.copy(points[0]);
  const grp = new THREE.Group();
  grp.add(m, cap);
  return grp;
}

/** Carte de normales d'écailles (rangées d'écailles arrondies qui se chevauchent). */
function scaleNormalMap() {
  const S = 256;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#000";
  g.fillRect(0, 0, S, S);
  const rows = 8, cols = 8, w = S / cols, h = S / rows;
  for (let r = rows; r >= -1; r--) {
    for (let k = -1; k <= cols; k++) {
      const x = k * w + (r % 2 ? w / 2 : 0), y = r * h;
      const grad = g.createRadialGradient(x, y - h * 0.2, 0, x, y - h * 0.2, w * 0.75);
      grad.addColorStop(0, "#fff");
      grad.addColorStop(0.75, "#888");
      grad.addColorStop(1, "#000");
      g.fillStyle = grad;
      g.beginPath();
      g.ellipse(x, y, w * 0.62, h * 0.95, 0, 0, Math.PI);
      g.fill();
    }
  }
  const src = g.getImageData(0, 0, S, S).data;
  const H = (x, y) => src[(((y + S) % S) * S + ((x + S) % S)) * 4] / 255;
  const out = g.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = H(x + 1, y) - H(x - 1, y), dy = H(x, y + 1) - H(x, y - 1);
      const nx = -dx * 3, ny = dy * 3, l = Math.hypot(nx, ny, 1), i = (y * S + x) * 4;
      out.data[i] = (nx / l * 0.5 + 0.5) * 255;
      out.data[i + 1] = (ny / l * 0.5 + 0.5) * 255;
      out.data[i + 2] = (1 / l * 0.5 + 0.5) * 255;
      out.data[i + 3] = 255;
    }
  }
  g.putImageData(out, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

// ------------------------------------------------------------------ dragon
export function buildDragon(options = {}) {
  const o = { ...DRAGON_DEFAULTS, ...options };
  const rand = rng(o.seed);
  const root = new THREE.Group();
  root.name = "dragon";
  const model = new THREE.Group(); // construit à ~6 m de haut, remis à l'échelle à la fin
  root.add(model);

  const scaleTex = scaleNormalMap();
  scaleTex.repeat.set(5, 4);
  const M = {
    body: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.15, normalMap: scaleTex, normalScale: new THREE.Vector2(1.6, 1.6) }),
    limb: new THREE.MeshStandardMaterial({ color: new THREE.Color(o.scales).lerp(new THREE.Color(o.scalesLight), 0.35), roughness: 0.45, metalness: 0.15, normalMap: scaleTex, normalScale: new THREE.Vector2(0.7, 0.7) }),
    claw: new THREE.MeshStandardMaterial({ color: "#1d1826", roughness: 0.35, metalness: 0.1 }),
    armor: new THREE.MeshStandardMaterial({ color: o.armor, roughness: 0.28, metalness: 0.92, side: THREE.DoubleSide }),
    gold: new THREE.MeshStandardMaterial({ color: o.gold, roughness: 0.22, metalness: 1 }),
    gem: new THREE.MeshStandardMaterial({ color: o.gem, roughness: 0.08, metalness: 0.2, emissive: o.gem, emissiveIntensity: 0.35 }),
    mane: new THREE.MeshStandardMaterial({ color: o.mane, roughness: 0.75, metalness: 0 }),
    horn: new THREE.MeshStandardMaterial({ color: o.horns, roughness: 0.55, metalness: 0.1 }),
    teeth: new THREE.MeshStandardMaterial({ color: "#f3ead2", roughness: 0.4 }),
    mouth: new THREE.MeshStandardMaterial({ color: "#a3203f", roughness: 0.55 }),
    eye: new THREE.MeshStandardMaterial({ color: o.eyes, emissive: o.eyes, emissiveIntensity: 1.2, roughness: 0.2 }),
    whisker: new THREE.MeshStandardMaterial({ color: "#121016", roughness: 0.5 }),
    leather: new THREE.MeshStandardMaterial({ color: "#4a3426", roughness: 0.7 }),
    rock: new THREE.MeshStandardMaterial({ color: o.rock, roughness: 0.9, flatShading: true }),
    base: new THREE.MeshStandardMaterial({ color: "#8a5a35", roughness: 0.85 }),
    grass: new THREE.MeshStandardMaterial({ color: "#a7a04a", roughness: 0.9 }),
  };
  // noms des parties : ce sont eux que l'éditeur de matériaux affiche
  const NAMES = { body: "Corps", limb: "Membres et tête", claw: "Griffes et piquants", armor: "Armure", gold: "Ornements dorés",
    gem: "Gemmes", mane: "Crinière", horn: "Cornes", teeth: "Crocs", mouth: "Gueule", eye: "Yeux", whisker: "Moustaches",
    leather: "Sangle en cuir", rock: "Rochers", base: "Socle", grass: "Herbe" };
  for (const [k, m] of Object.entries(M)) m.name = NAMES[k];
  const back = new THREE.Color(o.scales), mid = new THREE.Color(o.scalesLight), belly = new THREE.Color(o.belly);

  // ---------------------------------------------------------- colonne et corps
  const spine = new THREE.CatmullRomCurve3([
    V(-1.9, 0.22, -3.1), V(-0.7, 0.28, -2.75), V(0.55, 0.42, -2.15), V(0.35, 1.0, -1.15),
    V(0.0, 1.9, -0.65), V(0.0, 3.0, -0.25), V(0.0, 4.0, 0.15), V(0.0, 4.85, 0.0),
    V(0.0, 5.55, 0.32), V(0.0, 5.95, 0.85),
  ], false, "centripetal");
  const radius = (t) => {
    // queue fine -> hanches -> taille -> poitrail -> cou
    const k = [[0, 0.03], [0.12, 0.13], [0.3, 0.42], [0.45, 0.62], [0.6, 0.48], [0.74, 0.66], [0.86, 0.4], [0.95, 0.34], [1, 0.34]];
    for (let i = 0; i < k.length - 1; i++) if (t <= k[i + 1][0]) return THREE.MathUtils.lerp(k[i][1], k[i + 1][1], (t - k[i][0]) / (k[i + 1][0] - k[i][0]));
    return 0.3;
  };
  const bodyGeo = variableTube(spine, radius, {
    segments: 220, radial: 26, flatten: 0.92,
    color: (t, cosA, c) => {
      // ventre clair en plaques (bandes), dos sombre, flancs plus clairs
      if (cosA > 0.8) {
        const band = Math.sin(t * 260) > 0.6 ? 0.7 : 1;
        c.copy(belly).multiplyScalar(band);
      } else {
        c.copy(back).lerp(mid, Math.max(0, cosA + 0.1) * 0.7);
      }
    },
  });
  model.add(new THREE.Mesh(bodyGeo, M.body));

  // piquants dorsaux
  for (let t = 0.08; t < 0.88; t += 0.022) {
    const p = spine.getPointAt(t), T = spine.getTangentAt(t);
    const ref = V(0, -0.6, 1);
    const bellyDir = ref.sub(T.clone().multiplyScalar(ref.dot(T))).normalize();
    const out = bellyDir.clone().negate();
    const r = radius(t);
    const size = 0.1 + r * 0.35 * (0.8 + rand() * 0.4);
    const tip = p.clone().add(out.clone().multiplyScalar(r + size)).add(T.clone().multiplyScalar(-size * 0.6));
    model.add(hornCurve([p.clone().add(out.clone().multiplyScalar(r * 0.8)), tip], size * 0.35, M.claw, 6));
  }

  // ---------------------------------------------------------- pattes
  const claws = (at, dir, up, spread, size) => {
    const g = new THREE.Group();
    const side = new THREE.Vector3().crossVectors(dir, up).normalize();
    for (let i = 0; i < 4; i++) {
      const a = (i - 1.5) * spread;
      const d = dir.clone().applyAxisAngle(up, a);
      const base = at.clone().add(side.clone().multiplyScalar((i - 1.5) * size * 0.25));
      const tip = base.clone().add(d.clone().multiplyScalar(size)).add(up.clone().multiplyScalar(-size * 0.35));
      const mid = base.clone().lerp(tip, 0.5).add(up.clone().multiplyScalar(size * 0.18));
      g.add(hornCurve([base, mid, tip], size * 0.16, M.claw, 8));
    }
    return g;
  };
  for (const s of [-1, 1]) {
    // arrière : cuisse puissante, jambe digitigrade posée sur les rochers
    const hip = V(0.5 * s, 1.65, -0.75), knee = V(1.0 * s, 1.35, 0.2), ankle = V(1.0 * s, 0.9, -0.5), foot = V(1.0 * s, 0.62, -0.2);
    model.add(limb([hip, knee, ankle, foot], [0.55, 0.36, 0.2, 0.17], M.limb));
    model.add(claws(foot, V(0, -0.15, 1).normalize(), V(0, 1, 0), 0.32, 0.38));
  }
  // avant : une patte levée, griffes ouvertes ; l'autre plus basse
  model.add(limb([V(0.55, 3.95, 0.3), V(1.15, 3.4, 0.8), V(1.45, 3.95, 1.3)], [0.32, 0.22, 0.15], M.limb));
  model.add(claws(V(1.45, 3.95, 1.3), V(0.25, 0.55, 1).normalize(), V(-0.3, 0.6, -0.5).normalize(), 0.42, 0.48));
  model.add(limb([V(-0.55, 3.9, 0.3), V(-1.05, 3.2, 0.7), V(-1.15, 2.7, 1.1)], [0.32, 0.22, 0.15], M.limb));
  model.add(claws(V(-1.15, 2.7, 1.1), V(-0.1, -0.5, 1).normalize(), V(0, 0.8, 0.4).normalize(), 0.38, 0.44));

  // ---------------------------------------------------------- tête
  const head = new THREE.Group();
  const neckEnd = spine.getPointAt(1), neckDir = spine.getTangentAt(1);
  head.position.copy(neckEnd);
  // regarder vers l'avant, un peu vers le bas
  head.lookAt(neckEnd.clone().add(V(0, -0.35, 1).normalize().lerp(neckDir, 0.3)));
  head.scale.setScalar(1.45);
  model.add(head);

  const ell = (rx, ry, rz, mat, x, y, z, seg = 24) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, seg, Math.round(seg * 0.7)), mat);
    m.scale.set(rx, ry, rz);
    m.position.set(x, y, z);
    head.add(m);
    return m;
  };
  const headMat = M.limb;
  ell(0.4, 0.36, 0.48, headMat, 0, 0.08, 0.05);            // crâne
  ell(0.27, 0.19, 0.55, headMat, 0, 0.02, 0.55);           // museau
  ell(0.12, 0.08, 0.14, headMat, 0.13, 0.12, 0.98);        // naseaux
  ell(0.12, 0.08, 0.14, headMat, -0.13, 0.12, 0.98);
  for (const s of [-1, 1]) {
    ell(0.12, 0.06, 0.28, headMat, 0.2 * s, 0.25, 0.32);   // arcades
    const eye = ell(0.075, 0.05, 0.06, M.eye, 0.25 * s, 0.17, 0.4, 16);
    eye.rotation.y = 0.5 * s;
  }
  // mâchoire inférieure ouverte (pivot à l'arrière)
  const jaw = new THREE.Group();
  jaw.position.set(0, -0.12, 0.05);
  jaw.rotation.x = 0.55;
  head.add(jaw);
  const jawMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), headMat);
  jawMesh.scale.set(0.24, 0.11, 0.62);
  jawMesh.position.set(0, -0.04, 0.48);
  jaw.add(jawMesh);
  const tongue = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), M.mouth);
  tongue.scale.set(0.12, 0.05, 0.45);
  tongue.position.set(0, 0.04, 0.5);
  jaw.add(tongue);
  const palate = ell(0.22, 0.06, 0.5, M.mouth, 0, -0.1, 0.55);
  palate.rotation.x = -0.05;
  // crocs : rangées sur les bords des deux mâchoires
  for (let i = 0; i < 9; i++) {
    const z = 0.2 + i * 0.09, w = 0.2 - i * 0.008, len = i === 7 ? 0.2 : 0.08 + rand() * 0.04;
    for (const s of [-1, 1]) {
      head.add(hornCurve([V(w * s, -0.1, z), V(w * s, -0.1 - len, z + 0.015)], 0.025, M.teeth, 6));
      jaw.add(hornCurve([V((w - 0.02) * s, 0.0, z + 0.05), V((w - 0.02) * s, len * 0.9, z + 0.06)], 0.022, M.teeth, 6));
    }
  }
  // moustaches : longs filaments qui partent du museau
  for (const s of [-1, 1]) {
    const pts = [V(0.2 * s, 0.02, 0.95)];
    for (let k = 1; k <= 7; k++) pts.push(V((0.2 + k * 0.22) * s, -0.15 - Math.sin(k * 0.7) * 0.35 - k * 0.06, 0.95 - k * 0.18));
    const w = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.018, 6), M.whisker);
    head.add(w);
  }
  // cornes : grandes, recourbées vers l'arrière puis vers le haut
  for (const s of [-1, 1]) {
    head.add(hornCurve([V(0.2 * s, 0.3, 0.0), V(0.42 * s, 0.55, -0.35), V(0.62 * s, 0.95, -0.55), V(0.6 * s, 1.4, -0.4), V(0.45 * s, 1.7, -0.05)], 0.14, M.horn, 12));
    head.add(hornCurve([V(0.28 * s, 0.2, -0.1), V(0.6 * s, 0.25, -0.35), V(0.85 * s, 0.45, -0.4)], 0.05, M.horn, 8)); // petites cornes latérales
  }
  // couronne : bandeau d'or sur le front, gemme au centre
  // bandeau : arc d'or posé sur le front, d'une tempe à l'autre
  const crown = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.06, 10, 40, Math.PI), M.gold);
  crown.position.set(0, 0.2, 0.05);
  crown.rotation.set(-0.35, 0, 0);
  crown.scale.set(1, 0.75, 1.2);
  head.add(crown);
  for (const s of [-1, 1]) { // ailettes de la couronne
    const fin = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.3, 4), M.gold);
    fin.position.set(0.3 * s, 0.5, 0.15);
    fin.rotation.set(-0.4, 0, -0.5 * s);
    head.add(fin);
  }
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.08, 6), M.gold);
  plate.position.set(0, 0.46, 0.32);
  plate.rotation.x = 1.15;
  head.add(plate);
  const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.11, 0), M.gem);
  gem.position.set(0, 0.5, 0.37);
  gem.scale.set(1, 1.3, 0.6);
  gem.rotation.x = 1.15;
  head.add(gem);
  // crinière : mèches blanches qui flottent vers l'arrière
  for (let k = 0; k < 28; k++) {
    const s = k % 2 ? 1 : -1, a = (k / 28) * 0.9;
    const start = V(0.22 * s * (0.4 + rand()), 0.15 + rand() * 0.3, -0.1 - a * 0.35);
    const pts = [start];
    let p = start.clone();
    for (let i = 1; i <= 7; i++) {
      p = p.clone().add(V(s * (0.03 + rand() * 0.07), 0.04 + Math.sin(i * 1.3 + k) * 0.12 - i * 0.015, -0.3 - rand() * 0.1));
      pts.push(p);
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const g = variableTube(curve, (t) => 0.13 * Math.pow(1 - t, 0.6) + 0.012, { segments: 30, radial: 8, bellyRef: V(0, 1, 0) });
    head.add(new THREE.Mesh(g, M.mane));
  }
  // mèches le long du cou
  for (let t = 0.82; t < 0.97; t += 0.025) {
    const p = spine.getPointAt(t);
    for (const s of [-1, 1]) {
      const pts = [p.clone().add(V(0.25 * s, 0, -0.15))];
      for (let i = 1; i <= 4; i++) pts.push(pts[i - 1].clone().add(V(s * 0.12, -0.05 + rand() * 0.1, -0.2)));
      const g = variableTube(new THREE.CatmullRomCurve3(pts), (u) => 0.06 * (1 - u * 0.8), { segments: 16, radial: 6, bellyRef: V(0, 1, 0) });
      model.add(new THREE.Mesh(g, M.mane));
    }
  }

  // ---------------------------------------------------------- armure de poitrail
  const chestP = spine.getPointAt(0.74), chestR = radius(0.74);
  // SphereGeometry : phi = pi/2 pointe vers +Z ; on garde la face avant (~150°) et la hauteur du poitrail
  const breast = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 24, Math.PI / 2 - Math.PI * 0.36, Math.PI * 0.72, Math.PI * 0.2, Math.PI * 0.5), M.armor);
  breast.scale.set(chestR * 1.16, chestR * 1.5, chestR * 1.14);
  breast.position.copy(chestP).add(V(0, -0.05, -0.02));
  model.add(breast);
  // filets dorés horizontaux sur le plastron
  for (const dy of [-0.45, 0.45]) {
    const band = new THREE.Mesh(new THREE.TorusGeometry(1, 0.025, 6, 40, Math.PI * 0.8), M.gold);
    const ry = Math.sqrt(Math.max(0, 1 - (dy / 1.5) ** 2));
    band.scale.set(chestR * 1.18 * ry, chestR * 1.16 * ry, 1);
    band.position.copy(chestP).add(V(0, dy * chestR - 0.05, -0.02));
    band.rotation.set(Math.PI / 2, 0, Math.PI * 0.1); // arc de 0,1π à 0,9π, centré sur l'avant (+Z)
    model.add(band);
  }
  const chestGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.1, 0), M.gem);
  chestGem.position.copy(chestP).add(V(0, 0.05, chestR * 1.14));
  chestGem.scale.set(1, 1.3, 0.5);
  model.add(chestGem);
  // épaulières
  for (const s of [-1, 1]) {
    const pad = new THREE.Mesh(new THREE.SphereGeometry(0.34, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.45), M.armor);
    pad.position.set(0.5 * s, 4.12, 0.28);
    pad.rotation.z = -0.6 * s;
    pad.scale.set(1, 0.8, 1.1);
    model.add(pad);
    const stud = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), M.gold);
    stud.position.set(0.62 * s, 4.25, 0.45);
    model.add(stud);
  }
  // collier et sangle de taille
  const collar = new THREE.Mesh(new THREE.TorusGeometry(radius(0.87) * 1.15, 0.05, 8, 32), M.armor);
  collar.position.copy(spine.getPointAt(0.87));
  collar.lookAt(collar.position.clone().add(spine.getTangentAt(0.87)));
  model.add(collar);
  const strap = new THREE.Mesh(new THREE.TorusGeometry(radius(0.6) * 1.03, 0.04, 8, 32), M.leather);
  strap.position.copy(spine.getPointAt(0.6));
  strap.lookAt(strap.position.clone().add(spine.getTangentAt(0.6)));
  model.add(strap);
  const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.12, 0.05), M.gold);
  buckle.position.copy(spine.getPointAt(0.6)).add(V(0, 0, radius(0.6) * 1.05));
  model.add(buckle);

  // ---------------------------------------------------------- rochers
  const shard = (x, z, h, w, tilt) => {
    // éclat de roche : prisme pointu à 5 faces, incliné
    // bloc à 5 pans, sommet tronqué en biais (comme une roche fendue)
    const g = new THREE.CylinderGeometry(w * 0.45, w, h * 1.6, 5, 1);
    const pos = g.attributes.position;
    const tiltTop = (rand() - 0.5) * h * 0.8;
    for (let i = 0; i < pos.count; i++) {
      const top = pos.getY(i) > 0;
      pos.setXYZ(i, pos.getX(i) * (0.8 + rand() * 0.4), pos.getY(i) + (top ? pos.getX(i) / w * tiltTop : 0), pos.getZ(i) * (0.8 + rand() * 0.4));
    }
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, M.rock);
    m.position.set(x, h * 0.62, z);
    m.rotation.set(tilt, rand() * 3, tilt * 0.6);
    model.add(m);
    const foot = new THREE.Mesh(new THREE.DodecahedronGeometry(w * 1.1, 0), M.rock);
    foot.position.set(x, w * 0.4, z);
    foot.scale.y = 0.6;
    model.add(foot);
  };
  for (const s of [-1, 1]) {
    shard(1.0 * s, -0.2, 0.42, 0.42, 0.05);
    shard(1.35 * s, -0.5, 0.75, 0.26, -0.35 * s);
    shard(0.65 * s, 0.25, 0.55, 0.22, 0.45 * s);
    shard(1.3 * s, 0.3, 0.9, 0.2, -0.25 * s);
    shard(0.8 * s, -0.7, 0.6, 0.2, 0.3);
  }
  shard(0.2, -2.0, 0.3, 0.3, 0.2);
  shard(-1.0, -2.9, 0.22, 0.25, -0.2);

  if (o.base) {
    const base = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.18, 6.2), M.base);
    base.position.set(0, -0.09, -1.0);
    model.add(base);
    for (let i = 0; i < 60; i++) {
      const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.18, 5), M.grass);
      tuft.position.set((rand() - 0.5) * 4.3, 0.09, -1 + (rand() - 0.5) * 5.9);
      model.add(tuft);
    }
  }

  // ---------------------------------------------------------- mise à l'échelle
  model.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
  const box = new THREE.Box3().setFromObject(model);
  const h = box.max.y - Math.min(0, box.min.y);
  model.scale.setScalar(o.height / h);
  return root;
}
