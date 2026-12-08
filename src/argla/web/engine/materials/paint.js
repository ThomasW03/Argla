// Peinture sur le modèle, stockée par sommet.
//
// Chaque sommet porte une couleur peinte avec son opacité (paintColor, RGBA 8 bits) et un
// masque de relief (paintMask : 1 = texture en relief, 0 = lissé). La peinture ne dépend donc
// pas des coordonnées de texture du modèle : elle marche sur n'importe quel .glb, même mal
// déplié. Sa finesse dépend du nombre de sommets (idéal pour les zones, dégradés, salissures).
//
// Le shader standard de three.js est complété : couleur finale = mélange(couleur du matériau,
// couleur peinte, opacité), et l'intensité de la carte de normales est multipliée par le masque.

import * as THREE from "three";

const MAGIC = 0x41524c50; // "ARLP"

/** Liste ordonnée des maillages (même ordre dans l'éditeur et dans le rendu). */
export function meshesOf(object) {
  const out = [];
  object.traverse((o) => { if (o.isMesh) out.push(o); });
  return out;
}

/** Ajoute les attributs de peinture vides (transparent, relief intact) aux maillages qui n'en ont pas. */
export function ensurePaintAttributes(object) {
  for (const m of meshesOf(object)) {
    const g = m.geometry;
    const n = g.attributes.position.count;
    if (!g.attributes.paintColor) g.setAttribute("paintColor", new THREE.Uint8BufferAttribute(new Uint8Array(n * 4), 4, true));
    if (!g.attributes.paintMask) g.setAttribute("paintMask", new THREE.Uint8BufferAttribute(new Uint8Array(n).fill(255), 1, true));
  }
}

/** Branche la peinture dans le shader d'un matériau standard (une seule fois). */
export function patchMaterial(mat) {
  if (mat.userData.argla_paint) return;
  mat.userData.argla_paint = true;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 paintColor;\nattribute float paintMask;\nvarying vec4 vPaint;\nvarying float vPaintMask;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPaint = paintColor;\nvPaintMask = paintMask;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec4 vPaint;\nvarying float vPaintMask;")
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, pow(vPaint.rgb, vec3(2.2)), vPaint.a);")
      .replace("#include <normal_fragment_maps>", THREE.ShaderChunk.normal_fragment_maps.replace("mapN.xy *= normalScale;", "mapN.xy *= normalScale * vPaintMask;"));
  };
  mat.customProgramCacheKey = () => "argla-paint";
  mat.needsUpdate = true;
}

export function enablePaint(object) {
  ensurePaintAttributes(object);
  const seen = new Set();
  for (const m of meshesOf(object)) for (const mat of [].concat(m.material)) if (!seen.has(mat)) { seen.add(mat); patchMaterial(mat); }
}

// -------------------------------------------------------------- fichier
/** Format : [magie][longueur JSON][JSON {meshes:[{count}]}] puis, par maillage, count×4 couleurs + count masques. */
export function serializePaint(object) {
  const meshes = meshesOf(object);
  const meta = new TextEncoder().encode(JSON.stringify({ version: 1, meshes: meshes.map((m) => ({ count: m.geometry.attributes.position.count, name: m.name })) }));
  let size = 8 + meta.length;
  for (const m of meshes) size += m.geometry.attributes.position.count * 5;
  const buf = new Uint8Array(size);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, meta.length, true);
  buf.set(meta, 8);
  let off = 8 + meta.length;
  for (const m of meshes) {
    const g = m.geometry, n = g.attributes.position.count;
    buf.set(g.attributes.paintColor ? g.attributes.paintColor.array : new Uint8Array(n * 4), off);
    off += n * 4;
    buf.set(g.attributes.paintMask ? g.attributes.paintMask.array : new Uint8Array(n).fill(255), off);
    off += n;
  }
  return buf;
}

/** Recharge la peinture sur un modèle ; un maillage dont le nombre de sommets diffère est ignoré. */
export function deserializePaint(object, arrayBuffer) {
  const buf = new Uint8Array(arrayBuffer);
  const dv = new DataView(buf.buffer, buf.byteOffset);
  if (dv.getUint32(0, true) !== MAGIC) throw new Error("fichier de peinture invalide");
  const len = dv.getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(buf.subarray(8, 8 + len)));
  ensurePaintAttributes(object);
  const meshes = meshesOf(object);
  let off = 8 + len, skipped = 0;
  meta.meshes.forEach((info, i) => {
    const m = meshes[i], n = info.count;
    if (m && m.geometry.attributes.position.count === n) {
      m.geometry.attributes.paintColor.array.set(buf.subarray(off, off + n * 4));
      m.geometry.attributes.paintMask.array.set(buf.subarray(off + n * 4, off + n * 5));
      m.geometry.attributes.paintColor.needsUpdate = m.geometry.attributes.paintMask.needsUpdate = true;
    } else skipped++;
    off += n * 5;
  });
  enablePaint(object);
  return { skipped };
}

// -------------------------------------------------------------- pinceau
/**
 * Pinceau : agit sur les sommets à moins de `radius` (repère monde) du point touché.
 * mode : "color" | "erase" | "smooth" (retire le relief) | "relief" (le remet)
 * only : nom de partie (matériau) à laquelle limiter la peinture, ou null.
 */
export class Brush {
  constructor(object) {
    this.object = object;
    this.meshes = meshesOf(object);
    this.cacheWorld();
  }

  /** Positions et normales des sommets en repère monde (le modèle ne bouge pas pendant la peinture). */
  cacheWorld() {
    this.object.updateMatrixWorld(true);
    this.world = this.meshes.map((m) => {
      const p = m.geometry.attributes.position, nAttr = m.geometry.attributes.normal;
      const pos = new Float32Array(p.count * 3), nrm = new Float32Array(p.count * 3);
      const v = new THREE.Vector3(), nm = new THREE.Matrix3().getNormalMatrix(m.matrixWorld);
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
        pos.set([v.x, v.y, v.z], i * 3);
        if (nAttr) { v.fromBufferAttribute(nAttr, i).applyMatrix3(nm).normalize(); nrm.set([v.x, v.y, v.z], i * 3); }
      }
      m.geometry.computeBoundingSphere();
      const sphere = m.geometry.boundingSphere.clone().applyMatrix4(m.matrixWorld);
      return { pos, nrm, sphere };
    });
  }

  snapshot() {
    return this.meshes.map((m) => [m.geometry.attributes.paintColor.array.slice(), m.geometry.attributes.paintMask.array.slice()]);
  }

  restore(snap) {
    this.meshes.forEach((m, i) => {
      m.geometry.attributes.paintColor.array.set(snap[i][0]);
      m.geometry.attributes.paintMask.array.set(snap[i][1]);
      m.geometry.attributes.paintColor.needsUpdate = m.geometry.attributes.paintMask.needsUpdate = true;
    });
  }

  stroke(point, viewDir, { mode = "color", color = "#ffffff", radius = 0.3, strength = 0.5, hardness = 0.5, only = null } = {}) {
    const c = new THREE.Color(color); // valeurs sRGB 0..1 (le shader les linéarise)
    const rgb = [c.r * 255, c.g * 255, c.b * 255];
    const r2 = radius * radius;
    this.meshes.forEach((m, k) => {
      if (only && ![].concat(m.material).some((mat) => mat.name === only)) return;
      const w = this.world[k];
      if (w.sphere.center.distanceTo(point) > w.sphere.radius + radius) return;
      const col = m.geometry.attributes.paintColor.array, mask = m.geometry.attributes.paintMask.array;
      let touched = false;
      for (let i = 0, n = col.length / 4; i < n; i++) {
        const dx = w.pos[i * 3] - point.x, dy = w.pos[i * 3 + 1] - point.y, dz = w.pos[i * 3 + 2] - point.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > r2) continue;
        // ne pas peindre la face cachée (sommets tournés dans le sens du regard)
        if (viewDir && w.nrm[i * 3] * viewDir.x + w.nrm[i * 3 + 1] * viewDir.y + w.nrm[i * 3 + 2] * viewDir.z > 0.35) continue;
        const t = Math.sqrt(d2) / radius;
        const fall = t < hardness ? 1 : 1 - (t - hardness) / (1 - hardness + 1e-6);
        const a = Math.min(1, strength * fall * fall);
        if (a <= 0) continue;
        touched = true;
        if (mode === "color") {
          const old = col[i * 4 + 3] / 255;
          for (let j = 0; j < 3; j++) col[i * 4 + j] = old > 0.001 ? col[i * 4 + j] + (rgb[j] - col[i * 4 + j]) * a : rgb[j];
          col[i * 4 + 3] = Math.min(255, (old + (1 - old) * a) * 255);
        } else if (mode === "erase") {
          col[i * 4 + 3] = col[i * 4 + 3] * (1 - a);
        } else if (mode === "smooth") {
          mask[i] = mask[i] * (1 - a);
        } else if (mode === "relief") {
          mask[i] = mask[i] + (255 - mask[i]) * a;
        }
      }
      if (touched) m.geometry.attributes.paintColor.needsUpdate = m.geometry.attributes.paintMask.needsUpdate = true;
    });
  }

  clear(only = null) {
    for (const m of this.meshes) {
      if (only && ![].concat(m.material).some((mat) => mat.name === only)) continue;
      m.geometry.attributes.paintColor.array.fill(0);
      m.geometry.attributes.paintMask.array.fill(255);
      m.geometry.attributes.paintColor.needsUpdate = m.geometry.attributes.paintMask.needsUpdate = true;
    }
  }
}
