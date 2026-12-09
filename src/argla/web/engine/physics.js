// Physique et forces des scènes : les éléments deviennent des corps (dynamiques ou fixes) soumis à
// la gravité, au vent, aux explosions, poussées, attracteurs et tourbillons. La simulation est
// « cuite » en clés de timeline (x, profondeur, hauteur du sol, rotation) : le résultat se relit,
// se retouche clé par clé et s'exporte (vidéo, Ren'Py, Blender) comme une animation faite à la main.
//
// Repère de la scène : x = gauche/droite, z = profondeur (distance à la caméra, ≥ 0,6 m),
// lift = hauteur au-dessus du sol, rotation en degrés autour de la verticale. Un élément est un
// cylindre vertical de hauteur `height` et de rayon `height × largeur` (réglable).
//
// Format :
//   entité.physics = { mode: "aucune" | "dynamique" | "fixe", mass, bounce, friction, width, vx, vy, vz, spin }
//   scène.forces   = { gravity, drag, wind: { x, z, gust }, items: [{ type, x, z, lift, t, d, strength, radius, target, dx, dy, dz }] }

export const BODY_DEFAULTS = { mode: "aucune", mass: 70, bounce: 0.25, friction: 0.6, width: 0.22, vx: 0, vy: 0, vz: 0, spin: 0 };

export const FORCE_TYPES = {
  explosion: { label: "Explosion (souffle radial)", instant: true },
  poussee: { label: "Poussée sur un élément", instant: true },
  attracteur: { label: "Attracteur / répulseur" },
  vortex: { label: "Tourbillon" },
  rafale: { label: "Rafale de vent" },
};

/** Réglages de physique de la scène (créés avec leurs valeurs par défaut). */
export function forcesOf(scene) {
  const f = (scene.forces = { gravity: 9.81, drag: 0.6, items: [], ...(scene.forces || {}) });
  f.wind = { x: 0, z: 0, gust: 0.3, ...(f.wind || {}) };
  f.items ||= [];
  return f;
}

/** Réglages de physique d'un élément (créés avec leurs valeurs par défaut). */
export function bodyOf(e) {
  e.physics = { ...BODY_DEFAULTS, ...(e.physics || {}) };
  return e.physics;
}

/** Nouvelle force du type donné, centrée sur (x, z). */
export function newForce(type, at = {}, t = 0) {
  const base = { type, x: +(at.x ?? 0).toFixed(2), z: +(at.z ?? 5).toFixed(2), lift: 0, t: +t.toFixed(2), d: 2, strength: 8, radius: 4 };
  if (type === "poussee") Object.assign(base, { target: at.key || null, dx: 0, dy: 3, dz: -2, strength: 1 });
  if (type === "explosion") Object.assign(base, { strength: 300, radius: 5 });
  if (type === "rafale") Object.assign(base, { dx: 1, dz: 0, strength: 12, d: 1.5 });
  return base;
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const falloff = (dist, radius) => clamp(1 - dist / Math.max(0.01, radius), 0, 1);

/**
 * Simule la scène de `from` à `to` secondes. L'état de départ est celui des éléments tels
 * qu'ils sont (la scène doit être à l'instant `from`). Renvoie { clé d'élément: [clés timeline] }
 * pour les éléments dynamiques, échantillonnées `rate` fois par seconde.
 */
export function simulate(scene, { from = 0, to = 4, step = 1 / 120, rate = 12 } = {}) {
  const F = forcesOf(scene);
  const bodies = scene.entities
    .filter((e) => e.physics && e.physics.mode && e.physics.mode !== "aucune")
    .map((e) => {
      const p = { ...BODY_DEFAULTS, ...e.physics };
      return {
        e, p, dyn: p.mode === "dynamique",
        x: e.x, z: e.z, y: e.lift || 0, rot: e.rotation || 0, h: e.height || 1,
        r: Math.max(0.03, (e.height || 1) * p.width), m: Math.max(0.01, p.mass),
        vx: p.vx, vy: p.vy, vz: p.vz, w: p.spin,
      };
    });
  const dyn = bodies.filter((b) => b.dyn);
  const out = Object.fromEntries(dyn.map((b) => [b.e.key, []]));
  if (!dyn.length) return out;
  const fired = new Set();
  const sampleEvery = 1 / rate;
  let nextSample = from;
  const record = (t) => {
    for (const b of dyn) out[b.e.key].push({ t: +t.toFixed(3), x: +b.x.toFixed(4), z: +b.z.toFixed(4), height: b.h, lift: +b.y.toFixed(4), rotation: +(((b.rot % 360) + 540) % 360 - 180).toFixed(2), ease: "lineaire" });
  };

  for (let t = from; t <= to + 1e-9; t += step) {
    if (t >= nextSample - 1e-9) { record(t); nextSample += sampleEvery; }
    // impulsions instantanées (explosions, poussées) quand leur instant est atteint
    F.items.forEach((f, i) => {
      if (!FORCE_TYPES[f.type]?.instant || fired.has(i) || t < f.t) return;
      fired.add(i);
      for (const b of dyn) {
        if (f.type === "poussee") {
          if (f.target && f.target !== b.e.key) continue;
          if (!f.target && Math.hypot(b.x - f.x, b.z - f.z) > f.radius) continue;
          const k = f.strength;
          b.vx += (f.dx || 0) * k; b.vy += (f.dy || 0) * k; b.vz += (f.dz || 0) * k;
        } else {
          const dx = b.x - f.x, dz = b.z - f.z, dy = b.y + b.h / 2 - (f.lift || 0);
          const dist = Math.hypot(dx, dy, dz) || 0.01;
          const J = (f.strength * falloff(dist, f.radius)) / b.m; // impulsion / masse = Δv
          if (!J) continue;
          b.vx += (dx / dist) * J; b.vz += (dz / dist) * J;
          b.vy += Math.max(0.35, dy / dist) * J; // le souffle soulève
          b.w += ((dx >= 0 ? 1 : -1) * J * 40) / Math.max(0.3, b.h); // et fait tourner
        }
      }
    });

    for (const b of dyn) {
      let ax = 0, ay = -F.gravity, az = 0;
      // vent : traînée vers la vitesse du vent, plus forte pour un élément grand et léger
      const gust = 1 + (F.wind.gust || 0) * Math.sin(t * 1.7 + b.x) * Math.sin(t * 0.63 + b.z);
      let wx = F.wind.x * gust, wz = F.wind.z * gust;
      for (const f of F.items) {
        if (FORCE_TYPES[f.type]?.instant || t < f.t || t > f.t + (f.d || 0)) continue;
        const dx = f.x - b.x, dz = f.z - b.z, dy = (f.lift || 0) - (b.y + b.h / 2);
        const dist = Math.hypot(dx, dz) || 0.01;
        const k = falloff(dist, f.radius);
        if (f.type === "rafale") { const n = Math.hypot(f.dx || 0, f.dz || 0) || 1; wx += ((f.dx || 0) / n) * f.strength * k; wz += ((f.dz || 0) / n) * f.strength * k; }
        if (f.type === "attracteur") { const d3 = Math.hypot(dx, dy, dz) || 0.01; ax += (dx / d3) * f.strength * k; ay += (dy / d3) * f.strength * k; az += (dz / d3) * f.strength * k; }
        if (f.type === "vortex") {
          ax += (-dz / dist) * f.strength * k + (dx / dist) * f.strength * 0.25 * k;
          az += (dx / dist) * f.strength * k + (dz / dist) * f.strength * 0.25 * k;
          ay += f.strength * 0.35 * k; // aspiration vers le haut
          b.w += f.strength * 20 * k * step;
        }
      }
      const area = b.h * b.r * 2;
      const drag = (F.drag * area) / b.m;
      ax += (wx - b.vx) * drag; az += (wz - b.vz) * drag; ay += -b.vy * drag * 0.3;

      b.vx += ax * step; b.vy += ay * step; b.vz += az * step;
      b.x += b.vx * step; b.y += b.vy * step; b.z += b.vz * step;
      b.rot += b.w * step;

      // sol : rebond, puis frottement tant qu'il est posé
      if (b.y <= 0) {
        b.y = 0;
        b.vy = b.vy < -0.6 ? -b.vy * b.p.bounce : 0;
        if (b.vy === 0) {
          const sp = Math.hypot(b.vx, b.vz);
          const dec = b.p.friction * F.gravity * step;
          const k = sp > dec ? (sp - dec) / sp : 0;
          b.vx *= k; b.vz *= k;
          b.w *= Math.max(0, 1 - b.p.friction * 4 * step);
        }
      }
      // pas derrière la caméra
      if (b.z < 0.6) { b.z = 0.6; b.vz = Math.abs(b.vz) * b.p.bounce; }
    }

    // collisions entre éléments (cylindres verticaux qui se chevauchent en hauteur)
    for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
      const a = bodies[i], c = bodies[j];
      if (!a.dyn && !c.dyn) continue;
      if (a.y > c.y + c.h || c.y > a.y + a.h) continue;
      const dx = c.x - a.x, dz = c.z - a.z, dist = Math.hypot(dx, dz), min = a.r + c.r;
      if (dist >= min || dist < 1e-6) continue;
      const nx = dx / dist, nz = dz / dist, over = min - dist;
      const ia = a.dyn ? 1 / a.m : 0, ic = c.dyn ? 1 / c.m : 0, sum = ia + ic;
      a.x -= nx * over * (ia / sum); a.z -= nz * over * (ia / sum);
      c.x += nx * over * (ic / sum); c.z += nz * over * (ic / sum);
      const rv = (c.vx - a.vx) * nx + (c.vz - a.vz) * nz;
      if (rv >= 0) continue;
      const e = Math.min(a.p.bounce, c.p.bounce);
      const J = (-(1 + e) * rv) / sum;
      a.vx -= J * ia * nx; a.vz -= J * ia * nz;
      c.vx += J * ic * nx; c.vz += J * ic * nz;
    }
  }
  // clés allégées : une seule clé au début et à la fin de chaque immobilité
  for (const k of Object.keys(out)) {
    const ks = out[k];
    const same = (u, v) => Math.abs(u.x - v.x) < 1e-3 && Math.abs(u.z - v.z) < 1e-3 && Math.abs(u.lift - v.lift) < 1e-3 && Math.abs(u.rotation - v.rotation) < 0.05;
    out[k] = ks.filter((key, i) => i === 0 || i === ks.length - 1 || !(same(ks[i - 1], key) && same(key, ks[i + 1])));
  }
  return out;
}

/**
 * Simule puis écrit les clés dans la scène : les anciennes clés des éléments dynamiques entre
 * `from` et `to` sont remplacées. Renvoie le nombre d'éléments animés.
 */
export function bake(scene, opts = {}) {
  const { from = 0, to = 4 } = opts;
  const res = simulate(scene, opts);
  let n = 0;
  for (const e of scene.entities) {
    const ks = res[e.key];
    if (!ks) continue;
    e.keys = [...(e.keys || []).filter((k) => k.t < from - 1e-6 || k.t > to + 1e-6), ...ks].sort((a, b) => a.t - b.t);
    n++;
  }
  return n;
}
