// Rendu « photo » des personnages réalistes.
//
// - Peau : diffusion sous la surface simulée (la lumière « déborde » au-delà de la limite d'ombre,
//   davantage dans le rouge que dans le bleu, comme dans une vraie peau), en plus du reflet doux
//   (sheen) déjà porté par le matériau.
// - Studio : lumière principale douce et chaude, débouchage froid, contre-jour qui détache la
//   silhouette, environnement faible ; occlusion ambiante (GTAO) pour les contacts (plis, cou,
//   aisselles, sous le nez) ; courbe de réponse neutre ; vignettage et grain légers.
// Les réglages ne dépendent que de three.js : ils servent à l'atelier, au rendu 3D des scènes et
// au calcul des sprites réalistes.

import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";

// rayon de diffusion par canal (rouge > vert > bleu) : de combien la lumière dépasse la limite d'ombre
const SSS_WRAP = "vec3(0.5, 0.24, 0.12)";

/** Ajoute la diffusion sous-cutanée à un matériau standard / physique (une seule fois). */
export function applySkinShading(material) {
  if (!material || material.userData.argla_skin) return material;
  material.userData.argla_skin = true;
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <lights_physical_pars_fragment>",
      THREE.ShaderChunk.lights_physical_pars_fragment.replace(
        "vec3 irradiance = dotNL * directLight.color;",
        `vec3 irradiance = dotNL * directLight.color;
	{
		float rawNL = dot( geometryNormal, directLight.direction );
		vec3 wrapNL = clamp( ( vec3( rawNL ) + ${SSS_WRAP} ) / ( 1.0 + ${SSS_WRAP} ), 0.0, 1.0 );
		reflectedLight.directDiffuse += ( wrapNL - vec3( dotNL ) ) * directLight.color * BRDF_Lambert( material.diffuseColor );
	}`,
      ),
    );
  };
  material.customProgramCacheKey = () => "argla-skin";
  material.needsUpdate = true;
  return material;
}

/** Réglages de rendu des éléments d'un humain réaliste (aussi après rechargement d'un .glb). */
export function enhanceHuman(object) {
  object.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m) continue;
      if (m.name === "Peau") applySkinShading(m);
      if (["Cheveux", "Sourcils", "Cils"].includes(m.name) && m.map) {
        m.alphaToCoverage = true; // bords de mèches adoucis par l'anticrénelage
        m.side = THREE.DoubleSide;
        m.needsUpdate = true;
      }
    }
  });
  return object;
}

const FilmShader = {
  uniforms: { tDiffuse: { value: null }, uVignette: { value: 0.18 }, uGrain: { value: 0.025 }, uTime: { value: 0 } },
  vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uVignette, uGrain, uTime; varying vec2 vUv;
    float h(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + uTime) * 43758.5453); }
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec2 d = vUv - 0.5;
      c.rgb *= 1.0 - uVignette * smoothstep(0.25, 0.85, dot(d, d) * 2.2);
      c.rgb += (h(vUv * 1000.0) - 0.5) * uGrain;
      gl_FragColor = c;
    }`,
};

/**
 * Studio photo pour un rendu de personnage : lumières, environnement, post-traitement.
 * Renvoie { render(), setSize(w, h), lights, composer }.
 */
// ao (GTAO, three r0.170) : désactivé par défaut, il laisse un rectangle noir dans sa passe de normales
// (vu dans /creer sur fond clair, même scène vide) ; à réactiver avec { ao: true } une fois corrigé
export function photoStudio(renderer, scene, camera, { exposure = 0.8, ao = false } = {}) {
  // courbe « Neutral » (Khronos) : garde teinte et saturation de la peau, là où AgX la grise
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.45;

  const key = new THREE.DirectionalLight("#fff0e0", 2.6);
  key.position.set(3.5, 6, 5);
  key.castShadow = true;
  key.shadow.mapSize.set(4096, 4096);
  key.shadow.bias = -0.0002;
  key.shadow.normalBias = 0.015;
  key.shadow.radius = 6;
  Object.assign(key.shadow.camera, { left: -3, right: 3, top: 4, bottom: -1, near: 0.5, far: 30 });
  const fill = new THREE.HemisphereLight("#cfe0ff", "#5a4a40", 0.55);
  const rim = new THREE.DirectionalLight("#e8f0ff", 1.6);
  rim.position.set(-4, 5, -6);
  scene.add(key, fill, rim);

  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  // cible multi-échantillonnée : sans elle, alphaToCoverage (bords des mèches) n'adoucit rien
  const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  let gtao = null;
  if (ao) {
    gtao = new GTAOPass(scene, camera, size.x, size.y);
    gtao.updateGtaoMaterial({ radius: 0.12, distanceExponent: 1.6, thickness: 0.6, scale: 1.0, samples: 16 });
    gtao.blendIntensity = 0.85;
    composer.addPass(gtao);
  }
  composer.addPass(new OutputPass());
  const film = new ShaderPass(FilmShader);
  composer.addPass(film);
  return {
    lights: { key, fill, rim },
    composer,
    render() { film.uniforms.uTime.value = (film.uniforms.uTime.value + 0.37) % 100; composer.render(); },
    setSize(w, h) { composer.setSize(w, h); gtao?.setSize(w * renderer.getPixelRatio(), h * renderer.getPixelRatio()); },
  };
}
