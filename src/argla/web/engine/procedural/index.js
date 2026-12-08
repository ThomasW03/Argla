// Créatures procédurales : construit le modèle, l'exporte en .glb et en tire un sprite 2D.

import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { buildDragon, DRAGON_DEFAULTS } from "./dragon.js";
import { buildHuman, HUMAN_DEFAULTS, HUMAN_FIELDS } from "./human.js";
import { buildRealHuman, prepareRealHuman, REAL_DEFAULTS, REAL_FIELDS, LAYER_TYPES } from "./realhuman.js";
export { LAYER_TYPES };
import { enhanceHuman } from "../photoreal.js";

const DRAGON_FIELDS = [
  ...[["scales", "Écailles"], ["scalesLight", "Reflets"], ["belly", "Ventre"], ["armor", "Armure"], ["gold", "Ornements"],
      ["gem", "Gemmes"], ["mane", "Crinière"], ["eyes", "Yeux"]].map(([key, label]) => ({ key, label, type: "color" })),
  { key: "height", label: "Hauteur", type: "range", min: 1, max: 15, step: 0.5, unit: "m" },
  { key: "base", label: "Socle de figurine", type: "checkbox" },
];

/** Créatures disponibles : construction, valeurs par défaut et champs du formulaire de l'éditeur. */
export const KINDS = {
  realiste: { label: "Humain réaliste (MakeHuman, curseurs)", build: buildRealHuman, prepare: prepareRealHuman, defaults: REAL_DEFAULTS, fields: REAL_FIELDS, name: "Personne" },
  humain: { label: "Humain (générique)", build: buildHuman, defaults: HUMAN_DEFAULTS, fields: HUMAN_FIELDS, name: "Voyageuse" },
  dragon: { label: "Dragon oriental", build: buildDragon, defaults: DRAGON_DEFAULTS, fields: DRAGON_FIELDS, name: "Dragon céleste" },
};

/** Modèle -> fichier .glb (Blob). */
export async function toGLB(object) {
  // les animations (squelette des humains) partent dans le fichier avec le modèle
  const data = await new GLTFExporter().parseAsync(object, { binary: true, onlyVisible: true, animations: object.animations || [] });
  return new Blob([data], { type: "model/gltf-binary" });
}

/**
 * Rendu du modèle en sprite détouré (PNG à fond transparent), vue de trois quarts à hauteur
 * d'yeux, pour que la créature existe aussi dans le rendu 2D.
 */
export async function toSprite(object, { width = 768, height = 1024, azimuth = 28 } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(width, height, false);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.8;
  const key = new THREE.DirectionalLight(0xffffff, 2.0);
  key.position.set(3, 8, 8);
  scene.add(key, new THREE.HemisphereLight(0xffffff, 0x444444, 0.6));
  const clone = object.clone(true);
  scene.add(clone);
  // humain réaliste : peau diffusante, mèches adoucies, courbe neutre qui garde la teinte de peau
  let skin = false;
  enhanceHuman(clone).traverse((o) => { if (o.isMesh && [].concat(o.material).some((m) => m?.name === "Peau")) skin = true; });
  if (skin) { renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 0.9; }

  // cadrer la boîte englobante
  const box = new THREE.Box3().setFromObject(clone);
  const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
  const camera = new THREE.PerspectiveCamera(25, width / height, 0.1, 1000);
  const a = THREE.MathUtils.degToRad(azimuth);
  const dist = (Math.max(size.y, size.x * height / width) / 2) / Math.tan(THREE.MathUtils.degToRad(12.5)) * 1.12;
  camera.position.set(center.x + Math.sin(a) * dist, center.y, center.z + Math.cos(a) * dist);
  camera.lookAt(center);
  renderer.render(scene, camera);
  const blob = await new Promise((r) => renderer.domElement.toBlob(r, "image/png"));
  renderer.dispose();
  pmrem.dispose();
  return blob;
}

export async function createProcedural(kind, options) {
  const k = KINDS[kind];
  if (!k) throw new Error(`créature inconnue : ${kind}`);
  await k.prepare?.(options);
  const object = k.build(options);
  const [glb, sprite] = await Promise.all([toGLB(object), toSprite(object)]);
  const clips = Object.fromEntries((object.animations || []).map((c) => [c.name, +c.duration.toFixed(3)]));
  return { glb, sprite, object, clips };
}
