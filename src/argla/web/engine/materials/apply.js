// Matériaux par partie : un modèle est découpé en « parties » = ses matériaux (par nom).
// Les réglages de l'éditeur sont stockés dans l'asset (asset.materials[nom]) et appliqués au
// chargement, sans modifier le fichier .glb d'origine (on peut toujours revenir en arrière).
//
// Réglage d'une partie :
//   { color, roughness, metalness, emissive, texture: { type, scale, relief, dirt } }

import * as THREE from "three";
import { proceduralTextures } from "./textures.js";

/** Donne un nom stable aux matériaux qui n'en ont pas (ordre de parcours). */
export function nameParts(object) {
  let n = 0;
  const seen = new Set();
  object.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of [].concat(o.material)) {
      if (seen.has(m)) continue;
      seen.add(m);
      if (!m.name) m.name = `Matériau ${++n}`;
    }
  });
}

/** Liste des parties : [{ name, material, meshes }]. */
export function partsOf(object) {
  nameParts(object);
  const parts = new Map();
  object.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of [].concat(o.material)) {
      if (!parts.has(m.name)) parts.set(m.name, { name: m.name, material: m, meshes: [] });
      parts.get(m.name).meshes.push(o);
    }
  });
  return [...parts.values()];
}

/** Valeurs actuelles d'une partie (réglage enregistré, sinon celles du modèle). */
export function currentSettings(material, override = {}) {
  const base = material.userData.argla_orig || material;
  return {
    color: `#${(base.color || new THREE.Color(1, 1, 1)).getHexString()}`,
    roughness: base.roughness ?? 0.7,
    metalness: base.metalness ?? 0,
    emissive: base.emissiveIntensity && base.emissive && base.emissive.getHex() ? base.emissiveIntensity : 0,
    texture: { type: "aucune", scale: 4, relief: 1, dirt: 0.5 },
    ...override,
    ...(override.texture ? { texture: { type: "aucune", scale: 4, relief: 1, dirt: 0.5, ...override.texture } } : {}),
  };
}

function applyOne(mat, s) {
  // garder une copie de l'état d'origine pour pouvoir réinitialiser
  if (!mat.userData.argla_orig) {
    mat.userData.argla_orig = {
      color: mat.color?.clone(), roughness: mat.roughness, metalness: mat.metalness,
      emissive: mat.emissive?.clone(), emissiveIntensity: mat.emissiveIntensity,
      map: mat.map, normalMap: mat.normalMap, normalScale: mat.normalScale?.clone(), roughnessMap: mat.roughnessMap,
    };
  }
  const o = mat.userData.argla_orig;
  if (!s) { // réinitialiser
    if (o.color) mat.color.copy(o.color);
    Object.assign(mat, { roughness: o.roughness, metalness: o.metalness, map: o.map, normalMap: o.normalMap, roughnessMap: o.roughnessMap, emissiveIntensity: o.emissiveIntensity });
    if (o.emissive) mat.emissive.copy(o.emissive);
    if (o.normalScale) mat.normalScale.copy(o.normalScale);
    mat.needsUpdate = true;
    return;
  }
  if (s.color && mat.color) mat.color.set(s.color);
  if (s.roughness !== undefined) mat.roughness = s.roughness;
  if (s.metalness !== undefined) mat.metalness = s.metalness;
  if (s.emissive !== undefined && mat.emissive) {
    if (s.emissive > 0) { mat.emissive.set(s.color || "#ffffff"); mat.emissiveIntensity = s.emissive; }
    else mat.emissiveIntensity = 0;
  }
  const t = s.texture;
  const set = t && proceduralTextures(t.type, t.dirt ?? 0.5);
  if (set) {
    const rep = Math.max(0.25, t.scale ?? 4);
    const tiled = (tex) => { const c = tex.clone(); c.repeat.set(rep, rep); c.needsUpdate = true; return c; };
    mat.normalMap = tiled(set.normal);
    mat.normalScale = new THREE.Vector2(t.relief ?? 1, t.relief ?? 1);
    mat.roughnessMap = tiled(set.roughness);
    // la carte de détail ne remplace pas une vraie texture peinte (modèles importés)
    mat.map = o.map || tiled(set.detail);
  } else {
    Object.assign(mat, { map: o.map, normalMap: o.normalMap, roughnessMap: o.roughnessMap });
    if (o.normalScale) mat.normalScale.copy(o.normalScale);
  }
  mat.needsUpdate = true;
}

/**
 * Applique les réglages à un modèle. Les matériaux sont clonés une fois par modèle, pour ne
 * pas modifier les autres instances qui partagent le même fichier.
 */
export function applyMaterials(object, overrides = {}) {
  nameParts(object);
  const clones = new Map();
  object.traverse((o) => {
    if (!o.isMesh) return;
    const swap = (m) => {
      if (!m.userData.argla_owned) {
        if (!clones.has(m)) { const c = m.clone(); c.userData = { argla_owned: true }; clones.set(m, c); }
        return clones.get(m);
      }
      return m;
    };
    o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
  });
  const done = new Set();
  object.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of [].concat(o.material)) {
      if (done.has(m)) continue;
      done.add(m);
      applyOne(m, overrides[m.name]);
    }
  });
}
