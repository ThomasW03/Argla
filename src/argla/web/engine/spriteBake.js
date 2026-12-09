// Sprites 2D tirés d'un modèle 3D : le modèle (avec ses matériaux, sa peinture et ses animations)
// est rendu sous plusieurs angles et à plusieurs instants d'une animation, en vue orthographique
// (pas de déformation de perspective) et sous une lumière neutre (le moteur 2D le rééclaire).
//
// Convention d'angle : 0 = de face, 90 = tourné vers la droite de l'écran, 180 = de dos,
// 270 = tourné vers la gauche. C'est la même que la « Rotation (3D) » des entités.

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { applyMaterials } from "./materials/apply.js";
import { enhanceHuman } from "./photoreal.js";
import { deserializePaint } from "./materials/paint.js";
import { toonify, physicalize, readPixels, renderPass, edgeMask, inkLines, quantize, upscale, imageToCanvas } from "./styles.js";

export const ANGLE_SETS = {
  face: { label: "Face seulement", angles: [0] },
  trois: { label: "Face et trois-quarts", angles: [315, 0, 45] },
  quatre: { label: "4 directions", angles: [0, 90, 180, 270] },
  huit: { label: "8 directions", angles: [0, 45, 90, 135, 180, 225, 270, 315] },
};

export const ANGLE_NAMES = { 0: "face", 45: "3/4 droite", 90: "profil droit", 135: "3/4 dos droite", 180: "dos", 225: "3/4 dos gauche", 270: "profil gauche", 315: "3/4 gauche" };

/** Charge le modèle d'un asset tel que le rendu 3D l'affiche (matériaux, peinture, animations). */
export async function loadAssetModel(asset, resolveUrl) {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(resolveUrl(asset.model));
  const object = SkeletonUtils.clone(gltf.scene);
  applyMaterials(object, asset.materials || {});
  if (asset.paint) {
    const res = await fetch(`${resolveUrl(asset.paint)}?v=${asset.paint_rev || 0}`);
    if (res.ok) deserializePaint(object, await res.arrayBuffer());
  }
  const clips = [...gltf.animations];
  for (const [name, path] of Object.entries(asset.animations || {})) {
    const a = await loader.loadAsync(resolveUrl(path));
    for (const c of a.animations) { const k = c.clone(); k.name = name; clips.push(k); }
  }
  // expressions du visage disponibles (formes « expr_* » des humains réalistes)
  const exprs = {};
  object.traverse((o) => {
    if (o.userData?.expressions) Object.assign(exprs, o.userData.expressions);
    if (o.isMesh && o.morphTargetDictionary) for (const k of Object.keys(o.morphTargetDictionary)) if (k.startsWith("expr_") && !exprs[k]) exprs[k] = k.slice(5);
  });
  return { object, clips: Object.fromEntries(clips.map((c) => [c.name, c])), exprs };
}

/**
 * Rend les vues demandées. Renvoie [{ blob, url, angle, anim, frame, frames, label }].
 * Le cadrage est le même pour toutes les vues (même échelle), calculé sur toutes les poses.
 */
export async function bakeSprites(model, {
  angles = [0], elevation = 0, height = 768, anim = null, frames = 1, expression = null, expressionAmount = 1,
  style = "3d", tones = 3, line = 2, innerLines = true, pixelHeight = 64, colors = 16, pixelOutline = "selective",
} = {}) {
  const { object, clips } = model;
  const pixel = style === "pixel";
  const renderH = pixel ? pixelHeight : height;
  // en pixel art, pas d'anticrénelage : chaque pixel doit avoir une seule couleur
  const renderer = new THREE.WebGLRenderer({ antialias: !pixel, alpha: true, preserveDrawingBuffer: true });
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.9;
  const key = new THREE.DirectionalLight(0xffffff, 1.4);
  key.position.set(2, 6, 8);
  const ambient = new THREE.HemisphereLight(0xffffff, 0x555555, 0.6);
  scene.add(key, ambient);
  let restore = null;
  if (style === "realiste") {
    // éclairage studio 3 points : principale chaude, débouchage froid, contre-jour qui détache la silhouette
    restore = physicalize(object);
    enhanceHuman(object); // humain réaliste : peau diffusante, mèches adoucies
    renderer.toneMapping = THREE.NeutralToneMapping; // garde la teinte de la peau
    renderer.toneMappingExposure = 0.9;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    key.color.set("#fff1e0");
    key.intensity = 2.2;
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.radius = 6;
    key.shadow.bias = -0.0005;
    const fill = new THREE.DirectionalLight("#cfe0ff", 0.55);
    fill.position.set(-6, 3, 4);
    const rim = new THREE.DirectionalLight("#ffffff", 1.6);
    rim.position.set(-2, 5, -7);
    scene.add(fill, rim);
    ambient.intensity = 0.25;
    scene.environmentIntensity = 0.6;
  } else if (style !== "3d") {
    restore = toonify(object, tones);
    renderer.toneMapping = THREE.NoToneMapping;
    key.intensity = 3.0;   // lumière franche + ambiante faible = tons d'ombre bien séparés
    ambient.intensity = 0.55;
  }
  const pivot = new THREE.Group();
  pivot.add(object);
  scene.add(pivot);

  // expression de base du visage (une animation qui anime le visage la remplace)
  object.traverse((o) => {
    if (!o.isMesh || !o.morphTargetDictionary) return;
    for (const [k, i] of Object.entries(o.morphTargetDictionary)) if (k.startsWith("expr_")) o.morphTargetInfluences[i] = k === expression ? expressionAmount : 0;
  });
  const clip = anim && clips[anim];
  const mixer = clip ? new THREE.AnimationMixer(object) : null;
  if (mixer) mixer.clipAction(clip).play();
  const times = clip ? Array.from({ length: frames }, (_, i) => (i / frames) * clip.duration) : [0];

  // boîte englobante sur tous les angles et toutes les poses -> une seule échelle pour toutes les vues
  const box = new THREE.Box3();
  for (const t of times) {
    if (mixer) mixer.setTime(t);
    for (const a of angles) {
      pivot.rotation.y = THREE.MathUtils.degToRad(a);
      pivot.updateMatrixWorld(true);
      box.union(new THREE.Box3().setFromObject(object, true));
    }
  }
  const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
  const el = THREE.MathUtils.degToRad(elevation);
  const halfH = (size.y * Math.cos(el) + Math.max(size.x, size.z) * Math.sin(el)) / 2 * 1.06;
  const halfW = Math.max(size.x, size.z) / 2 * 1.06;
  const aspect = halfW / halfH;
  const width = Math.max(pixel ? 8 : 64, Math.round(renderH * aspect));
  renderer.setSize(width, renderH, false);
  const radius = size.length() / 2;
  const dist = radius * 3;
  // plans proches / lointains serrés autour du modèle : la passe de profondeur garde de la précision
  const cam = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, dist - radius * 1.1, dist + radius * 1.1);
  cam.position.set(center.x, center.y + Math.sin(el) * dist, center.z + Math.cos(el) * dist);
  cam.lookAt(center);
  if (style === "realiste") {
    // ombre portée de la lumière principale : caméra d'ombre ajustée au modèle
    const sc = key.shadow.camera;
    Object.assign(sc, { left: -radius, right: radius, top: radius, bottom: -radius, near: 0.1, far: radius * 8 });
    key.position.copy(center).add(new THREE.Vector3(radius * 1.2, radius * 2.4, radius * 2.6));
    key.target.position.copy(center);
    scene.add(key.target);
    sc.updateProjectionMatrix();
  }

  const depthMat = new THREE.MeshDepthMaterial();
  const normalMat = new THREE.MeshNormalMaterial();
  const out = [];
  for (let f = 0; f < times.length; f++) {
    if (mixer) mixer.setTime(times[f]);
    for (const a of angles) {
      pivot.rotation.y = THREE.MathUtils.degToRad(a);
      renderer.render(scene, cam);
      let canvas = renderer.domElement;
      if (style !== "3d" && style !== "realiste") {
        const color = readPixels(renderer);
        const needEdges = pixel ? pixelOutline !== "none" : line > 0;
        if (needEdges) {
          const depth = renderPass(renderer, scene, cam, depthMat);
          const normal = renderPass(renderer, scene, cam, normalMat);
          if (pixel) {
            quantize(color, colors);
            const mask = edgeMask(color, depth, normal, { thickness: 1, inner: false });
            inkLines(color, mask, { selective: pixelOutline === "selective" });
          } else {
            const mask = edgeMask(color, depth, normal, { thickness: line, inner: innerLines });
            inkLines(color, mask);
          }
        } else if (pixel) quantize(color, colors);
        canvas = pixel ? upscale(color, Math.max(1, Math.round(height / pixelHeight))) : imageToCanvas(color);
      }
      const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
      const name = ANGLE_NAMES[a] ?? `${a}°`;
      out.push({
        blob, url: URL.createObjectURL(blob), angle: a, anim: clip ? anim : null, frame: f, frames: times.length,
        style,
        label: `${clip ? `${anim} ${f + 1}/${times.length} · ${name}` : name}${style !== "3d" ? ` · ${style === "realiste" ? "réaliste" : style}` : ""}`,
      });
    }
  }
  restore?.();
  pivot.remove(object);
  renderer.dispose();
  pmrem.dispose();
  return out;
}
