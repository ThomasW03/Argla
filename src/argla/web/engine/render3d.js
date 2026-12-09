// Rendu 3D du moteur Argla (three.js). Lit exactement le même format de scène que le rendu 2D.
//
// Correspondance des repères : scène (x droite, y haut, z profondeur) -> three (-x, y, z),
// caméra de la scène en (0, hauteur, 0) regardant vers +z. Avec la caméra de la scène,
// l'image 3D se superpose à l'image 2D ; la caméra libre permet ensuite de tourner autour.
//
// - Décor : l'image est projetée depuis la caméra de la scène sur un sol infini et un fond
//   lointain (« projection mapping »), donc il reste en place quand on se déplace un peu.
// - Entités : modèle 3D (.glb) si l'asset en a un, sinon carte (sprite) debout sur le sol,
//   tournée vers la caméra. Une copie invisible orientée vers le soleil porte l'ombre, pour
//   garder une silhouette entière quelle que soit la direction de la lumière.
// - Lumière directionnelle avec ombres douces, lumière ambiante, brume.
// - Post-traitement : flou de profondeur, halo, puis étalonnage/vignettage/grain identiques au 2D.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { applyMaterials } from "./materials/apply.js";
import { deserializePaint } from "./materials/paint.js";
import { calibrate, depthAt, groundDepth, MAX_DEPTH } from "./depth.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { BokehPass } from "three/addons/postprocessing/BokehPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { enhanceHuman } from "./photoreal.js";
import { EXPRESSIONS } from "./procedural/expressions.js";
import { backdropPath } from "./render2d.js";

const toThree = (x, y, z) => new THREE.Vector3(-x, y, z);

/**
 * Rend un maillage souple (cheveux, cape, écharpe) sensible au vent : chaque sommet tourne autour
 * du point d'attache (le haut du maillage), d'autant plus qu'il en est loin, comme un tissu qui se
 * soulève ; un flottement court parcourt le tissu. `souplesse` : 1 pour une cape, moins pour des
 * cheveux (plus raides, plus courts).
 */
function windify(mesh) {
  const geo = mesh.geometry;
  geo.computeBoundingBox();
  const { min, max } = geo.boundingBox;
  const name = `${mesh.name} ${mesh.parent?.name || ""}`;
  const souplesse = /cape|cloak/i.test(name) ? 1 : /echarpe|écharpe|scarf/i.test(name) ? 0.7 : 0.3;
  const uniforms = {
    uWindDir: { value: new THREE.Vector3() }, uWindUp: { value: new THREE.Vector3(0, 1, 0) },
    uWindAngle: { value: 0 }, uWindTime: { value: 0 }, uWindSpeed: { value: 0 },
    uTop: { value: max.y }, uSpan: { value: Math.max(1e-3, max.y - min.y) },
  };
  mesh.userData.wind = uniforms;
  mesh.userData.windSouplesse = souplesse;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const out = mats.map((m) => {
    const c = m.clone();
    const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey?.();
    c.onBeforeCompile = (shader, renderer) => {
      prev?.call(c, shader, renderer); // garder les retouches déjà posées (peau, peinture…)
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = `uniform vec3 uWindDir; uniform vec3 uWindUp; uniform float uWindAngle; uniform float uWindTime; uniform float uWindSpeed; uniform float uTop; uniform float uSpan;
${shader.vertexShader}`
        .replace("#include <skinning_vertex>", `#include <skinning_vertex>
        if (uWindAngle > 0.0) {
          float L = max(0.0, uTop - position.y);              // distance au point d'attache
          float k = clamp(L / uSpan, 0.0, 1.0);
          float ph = uWindTime * (1.6 + uWindSpeed * 0.15);
          float gust = 0.75 + 0.18 * sin(ph + position.x * 3.0) + 0.07 * sin(ph * 2.7 + 1.3);
          float th = uWindAngle * gust * (0.35 + 0.65 * k);   // le bas du tissu se soulève plus
          transformed += uWindDir * sin(th) * L + uWindUp * (1.0 - cos(th)) * L;
          // flottement : une onde qui court le long du tissu, perpendiculaire au vent
          vec3 side = normalize(cross(uWindUp, uWindDir) + vec3(1e-4));
          transformed += side * sin(ph * 4.0 - L * 9.0 + position.x * 6.0) * 0.035 * L * min(1.0, uWindSpeed / 12.0);
        }`);
    };
    c.customProgramCacheKey = () => `wind-${prevKey || ""}`;
    return c;
  });
  mesh.material = Array.isArray(mesh.material) ? out : out[0];
  return mesh;
}
const MODES = { "soft-light": 1, screen: 2, multiply: 3 };
const GRADE_LAYERS = {
  neutre: [],
  chaud: [["soft-light", "#ffb070", 0.28], ["screen", "#ff9a50", 0.04]],
  froid: [["soft-light", "#6f9fff", 0.3], ["multiply", "#dde8ff", 0.25]],
  cinema: [["soft-light", "#1f7a8c", 0.35], ["screen", "#ff9a50", 0.07]],
  nuit: [["multiply", "#4b63a8", 0.45], ["screen", "#0a1a40", 0.15]],
  reve: [["screen", "#ffd6f2", 0.14], ["soft-light", "#fff0c0", 0.2]],
  sepia: [["soft-light", "#c08a50", 0.4]],
};

// ------------------------------------------------------------------ shaders
const PROJECTED = {
  vertexShader: /* glsl */ `
    varying vec3 vWorld;
    void main() {
      vec4 w = modelMatrix * vec4(position, 1.0);
      vWorld = w.xyz;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D map;
    uniform mat4 uProjector;
    uniform vec3 uCamPos, uZenith, uHorizonSky, uGround;
    uniform float uHasMap, uRelief;
    varying vec3 vWorld;
    void main() {
      // hors de l'image : un ciel en dégradé et un sol uni, tirés des couleurs du décor
      vec3 dir = normalize(vWorld - uCamPos);
      vec3 col = dir.y >= 0.0 ? mix(uHorizonSky, uZenith, pow(clamp(dir.y * 2.5, 0.0, 1.0), 0.6)) : uGround;
      vec4 p = uProjector * vec4(vWorld, 1.0);
      if (uHasMap > 0.5 && p.w > 0.0) {
        vec2 uv = p.xy / p.w * 0.5 + 0.5;
        vec3 tex = texture2D(map, clamp(uv, 0.001, 0.999)).rgb;
        // dans le cadre : l'image exacte ; au-delà, fondu progressif vers le dégradé
        float out_ = max(max(-uv.x, uv.x - 1.0), max(-uv.y, uv.y - 1.0));
        // et fondu près de la caméra d'origine (sinon une arête nette apparaît derrière elle)
        float near_ = 1.0 - smoothstep(0.2, 1.2, p.w);
        // avec un décor en relief, l'intérieur du cadre est couvert par le relief : ce qu'on voit
        // ici, ce sont ses trous (derrière les objets) -> couleur moyenne, pas l'image recopiée
        float inside = step(out_, 0.0) * uRelief;
        col = mix(tex, col, max(max(smoothstep(0.0, 0.3, out_), near_), inside));
      }
      gl_FragColor = vec4(col, 1.0);
      #include <colorspace_fragment>
    }`,
};

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uExposure: { value: 1 }, uContrast: { value: 1 }, uSaturation: { value: 1 }, uSepia: { value: 0 },
    uVignette: { value: 0 }, uGrain: { value: 0 }, uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) },
    uM1: { value: 0 }, uC1: { value: new THREE.Color() }, uA1: { value: 0 },
    uM2: { value: 0 }, uC2: { value: new THREE.Color() }, uA2: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uExposure, uContrast, uSaturation, uSepia, uVignette, uGrain, uTime, uA1, uA2;
    uniform int uM1, uM2;
    uniform vec3 uC1, uC2;
    uniform vec2 uRes;
    varying vec2 vUv;
    vec3 softLight(vec3 b, vec3 s) {
      return mix(2.0*b*s + b*b*(1.0-2.0*s), sqrt(max(b, 0.0))*(2.0*s-1.0) + 2.0*b*(1.0-s), step(0.5, s));
    }
    vec3 blendWith(int m, vec3 b, vec3 s) {
      if (m == 1) return softLight(b, s);
      if (m == 2) return 1.0 - (1.0-b)*(1.0-s);
      if (m == 3) return b*s;
      return b;
    }
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      c = mix(c, blendWith(uM1, c, uC1), uA1);
      c = mix(c, blendWith(uM2, c, uC2), uA2);
      c *= uExposure;
      c = (c - 0.5) * uContrast + 0.5;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, uSaturation);
      vec3 sep = vec3(dot(c, vec3(0.393, 0.769, 0.189)), dot(c, vec3(0.349, 0.686, 0.168)), dot(c, vec3(0.272, 0.534, 0.131)));
      c = mix(c, sep, uSepia);
      vec2 d = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
      c *= 1.0 - uVignette * smoothstep(0.35, 0.95, length(d) / length(vec2(uRes.x / uRes.y, 1.0) * 0.5) * 0.95);
      float n = fract(sin(dot(vUv * uRes + uTime, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
      c += n * uGrain * 0.6;
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`,
};

function blobTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(0,0,0,0.6)");
  grad.addColorStop(0.45, "rgba(0,0,0,0.3)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

/**
 * Relief automatique d'un sprite : on « gonfle » sa silhouette (carte de hauteur = silhouette
 * floutée) et on en tire une carte de normales. Une carte plate réagit alors à la lumière
 * comme un volume : bords arrondis, côté éclairé / côté sombre, contre-jour sur les contours.
 */
function reliefNormalMap(img) {
  const s = Math.min(1, 320 / Math.max(img.width, img.height));
  const w = Math.max(8, Math.round(img.width * s)), h = Math.max(8, Math.round(img.height * s));
  const sil = document.createElement("canvas");
  sil.width = w; sil.height = h;
  const g = sil.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#000";
  g.fillRect(0, 0, w, h);
  const mask = document.createElement("canvas");
  mask.width = w; mask.height = h;
  const m = mask.getContext("2d");
  m.drawImage(img, 0, 0, w, h);
  m.globalCompositeOperation = "source-in";
  m.fillStyle = "#fff";
  m.fillRect(0, 0, w, h);
  // deux échelles : un arrondi large (le corps) et un plus fin (les membres)
  g.filter = `blur(${Math.max(2, w * 0.09).toFixed(1)}px)`;
  g.globalAlpha = 0.6;
  g.drawImage(mask, 0, 0);
  g.filter = `blur(${Math.max(1, w * 0.025).toFixed(1)}px)`;
  g.globalAlpha = 0.4;
  g.globalCompositeOperation = "lighter";
  g.drawImage(mask, 0, 0);
  const hgt = g.getImageData(0, 0, w, h).data;
  const H = (x, y) => hgt[(Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))) * 4] / 255;
  const out = g.createImageData(w, h);
  const k = 6;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = H(x + 1, y) - H(x - 1, y), dy = H(x, y + 1) - H(x, y - 1);
      let nx = -dx * k, ny = dy * k, nz = 1; // repère tangent : +Y vers le haut de l'image
      const l = Math.hypot(nx, ny, nz);
      const i = (y * w + x) * 4;
      out.data[i] = ((nx / l) * 0.5 + 0.5) * 255;
      out.data[i + 1] = ((ny / l) * 0.5 + 0.5) * 255;
      out.data[i + 2] = ((nz / l) * 0.5 + 0.5) * 255;
      out.data[i + 3] = 255;
    }
  }
  g.putImageData(out, 0, 0);
  const tex = new THREE.CanvasTexture(sil);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

// ------------------------------------------------------------------ rendu
export class Renderer3D {
  constructor(container, resolveUrl = (p) => p) {
    this.resolveUrl = resolveUrl;
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.NoToneMapping; // même rendu des couleurs que le 2D
    this.canvas = this.renderer.domElement;
    this.canvas.id = "canvas3d";
    container.appendChild(this.canvas);

    this.scene3 = new THREE.Scene();
    this.sceneCam = new THREE.PerspectiveCamera(45, 1.5, 0.1, 2000); // caméra de la scène (fixe)
    this.freeCam = new THREE.PerspectiveCamera(45, 1.5, 0.1, 2000); // caméra libre
    this.controls = new OrbitControls(this.freeCam, this.canvas);
    this.controls.enableDamping = true;
    this.controls.enabled = false;
    this.controls.addEventListener("change", () => this.requestRender());
    this.free = false;
    this.billboard = true;

    this.textures = new Map();
    this.models = new Map();
    this.gltf = new GLTFLoader();
    this.blob = blobTexture();
    this.entities = new Map(); // key -> { group, card, caster, blob, model, sig }
    this.pending = new Map(); // key -> { sig, promise }
    this.selected = null;

    this.buildWorld();
    this.buildComposer();
    this.loop();
  }

  buildWorld() {
    const s = this.scene3;
    // reflets d'un intérieur neutre : sans eux, les métaux (armures, or) paraissent noirs
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    s.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    s.environmentIntensity = 0.35;
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
    s.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffffff, 2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.radius = 4;
    s.add(this.sun, this.sun.target);

    this.projUniforms = {
      map: { value: null }, uProjector: { value: new THREE.Matrix4() }, uHasMap: { value: 0 }, uRelief: { value: 0 },
      uCamPos: { value: new THREE.Vector3() }, uZenith: { value: new THREE.Color(0x334466) },
      uHorizonSky: { value: new THREE.Color(0x99aabb) }, uGround: { value: new THREE.Color(0x333333) },
    };
    const projMat = new THREE.ShaderMaterial({ ...PROJECTED, uniforms: this.projUniforms, depthWrite: true });
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), projMat);
    this.ground.rotation.x = -Math.PI / 2;
    s.add(this.ground);
    // dôme qui entoure la scène : l'image du décor y est projetée, le reste est un ciel en dégradé
    const domeMat = new THREE.ShaderMaterial({ ...PROJECTED, uniforms: this.projUniforms, side: THREE.BackSide, depthWrite: false });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(900, 64, 32), domeMat);
    this.dome.renderOrder = -1;
    s.add(this.dome);
    this.shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.ShadowMaterial({ opacity: 0.5 }));
    this.shadowCatcher.rotation.x = -Math.PI / 2;
    this.shadowCatcher.position.y = 0.002;
    this.shadowCatcher.receiveShadow = true;
    s.add(this.shadowCatcher);
    this.selBox = new THREE.BoxHelper(undefined, 0xa78bfa);
    this.selBox.visible = false;
    s.add(this.selBox);
  }

  buildComposer() {
    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(this.scene3, this.sceneCam);
    this.bokeh = new BokehPass(this.scene3, this.sceneCam, { focus: 6, aperture: 0, maxblur: 0.01 });
    this.bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.3, 0.6, 0.72);
    this.output = new OutputPass();
    this.grade = new ShaderPass(GradeShader);
    for (const p of [this.renderPass, this.bokeh, this.bloom, this.output, this.grade]) this.composer.addPass(p);
  }

  // -------------------------------------------------------------- caméras
  get camera() {
    return this.free ? this.freeCam : this.sceneCam;
  }

  setFreeCamera(on) {
    this.free = on;
    this.controls.enabled = on;
    if (on && !this.freeInit) this.resetView();
    this.renderPass.camera = this.bokeh.camera = this.camera;
    this.requestRender();
  }

  resetView() {
    this.freeInit = true;
    this.freeCam.position.copy(this.sceneCam.position);
    this.freeCam.fov = this.sceneCam.fov;
    this.freeCam.updateProjectionMatrix();
    this.controls.target.set(0, this.scene?.camera.height * 0.6 || 1, 6);
    this.controls.update();
    this.requestRender();
  }

  setBillboard(on) {
    this.billboard = on;
    this.requestRender();
  }

  /** keepStyle : rendu hors écran (export, vidéo) sans toucher à la taille affichée. */
  resize(w, h, dpr, keepStyle = false) {
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    if (!keepStyle) {
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
      this.displaySize = { w, h, dpr };
    }
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
    this.grade.uniforms.uRes.value.set(w * dpr, h * dpr);
    this.applyCamera();
    this.requestRender();
  }

  applyCamera() {
    if (!this.scene) return;
    const c = this.scene.camera;
    const W = this.scene.width, H = this.scene.height;
    for (const cam of [this.sceneCam, this.freeCam]) {
      cam.aspect = W / H;
      cam.fov = c.fov;
    }
    const sc = this.sceneCam;
    sc.position.set(0, c.height, 0);
    sc.lookAt(0, c.height, 1);
    // horizon décalé = décentrement de l'objectif (pas d'inclinaison), comme en 2D
    sc.setViewOffset(W, H, 0, (0.5 - c.horizon) * H, W, H);
    sc.updateProjectionMatrix();
    sc.updateMatrixWorld();
    this.freeCam.updateProjectionMatrix();
    this.projUniforms.uProjector.value.multiplyMatrices(sc.projectionMatrix, sc.matrixWorldInverse);
    this.projUniforms.uCamPos.value.copy(sc.position);
    this.dome.position.set(0, 0, 0);
  }

  // ------------------------------------------------------------- textures
  texture(path) {
    if (!path) return Promise.resolve(null);
    const url = this.resolveUrl(path);
    if (!this.textures.has(url)) {
      this.textures.set(url, new Promise((resolve) =>
        new THREE.TextureLoader().load(url, (t) => {
          t.colorSpace = THREE.SRGBColorSpace;
          t.anisotropy = 8;
          resolve(t);
        }, undefined, () => resolve(null))
      ));
    }
    return this.textures.get(url);
  }

  model(path) {
    const url = this.resolveUrl(path);
    if (!this.models.has(url)) {
      this.models.set(url, new Promise((resolve) => this.gltf.load(url, (g) => resolve(g), undefined, () => resolve(null))));
    }
    return this.models.get(url);
  }

  // -------------------------------------------------------------- scène
  /** Met la scène 3D en accord avec la description (incrémental, par clé d'entité). */
  async setScene(scene, assets) {
    this.scene = scene;
    this.assets = assets;
    this.applyCamera();
    this.applyLights();
    this.applyPost();
    await this.applyBackdrop();
    const keys = new Set(scene.entities.map((e) => e.key));
    for (const [key, obj] of this.entities) {
      if (!keys.has(key)) {
        this.scene3.remove(obj.group, obj.blob);
        this.entities.delete(key);
      }
    }
    await Promise.all(scene.entities.map((e) => this.syncEntity(e)));
    this.updateSelection();
    this.requestRender();
  }

  applyLights() {
    const L = this.scene.light;
    const az = THREE.MathUtils.degToRad(L.azimuth), el = THREE.MathUtils.degToRad(Math.max(3, Math.min(89, L.elevation)));
    // direction vers la lumière : az = 0 -> depuis la caméra, 90 -> depuis la droite
    const dir = toThree(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    const center = this.sceneBounds();
    this.sun.position.copy(center.clone().add(dir.multiplyScalar(40)));
    this.sun.target.position.copy(center);
    this.sun.color.set(L.color);
    this.sun.intensity = L.intensity * 2.6;
    const span = 18;
    Object.assign(this.sun.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 1, far: 120 });
    this.sun.shadow.camera.updateProjectionMatrix();
    this.hemi.color.set(L.ambient);
    this.hemi.groundColor.set(new THREE.Color(L.ambient).multiplyScalar(0.35));
    this.hemi.intensity = 1.6;
    this.shadowCatcher.material.opacity = Math.min(0.75, 0.25 + 0.45 * L.intensity);
    const fog = this.scene.atmosphere;
    this.scene3.fog = fog.density > 0 ? new THREE.FogExp2(fog.fog, fog.density * 0.9) : null;
    this.lightDir = { x: Math.sin(az), z: -Math.cos(az) }; // horizontal, repère scène
  }

  sceneBounds() {
    const es = this.scene.entities;
    if (!es.length) return new THREE.Vector3(0, 0, 6);
    const x = es.reduce((a, e) => a + e.x, 0) / es.length, z = es.reduce((a, e) => a + e.z, 0) / es.length;
    return toThree(x, 0, z);
  }

  async applyBackdrop() {
    const path = backdropPath(this.scene, this.assets);
    const c = this.scene.camera;
    const decor = this.assets[this.scene.backdrop];
    const depth = decor?.depth && decor.depth.image === path && this.scene.backdropRelief !== false ? decor.depth.path : null;
    const key = `${path}|${c.horizon}|${c.fov}|${c.height}|${depth}`;
    if (path && key === this.backdropShown) return;
    this.backdropShown = key;
    const tex = await this.texture(path);
    this.projUniforms.map.value = tex;
    this.projUniforms.uHasMap.value = tex ? 1 : 0;
    const u = this.projUniforms;
    if (tex) {
      // moyennes par bandes horizontales : haut = zénith, juste au-dessus de l'horizon = ciel bas, dessous = sol
      const N = 16;
      const c = document.createElement("canvas");
      c.width = 1; c.height = N;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(tex.image, 0, 0, 1, N);
      const d = g.getImageData(0, 0, 1, N).data;
      const row = (i) => [d[i * 4] / 255, d[i * 4 + 1] / 255, d[i * 4 + 2] / 255];
      const hz = Math.max(1, Math.min(N - 1, Math.floor(this.scene.camera.horizon * N)));
      const groundRows = [...Array(N - hz).keys()].map((i) => row(hz + i));
      const avg = groundRows.reduce((a, r) => a.map((v, i) => v + r[i] / groundRows.length), [0, 0, 0]);
      u.uZenith.value.setRGB(...row(0), THREE.SRGBColorSpace);
      u.uHorizonSky.value.setRGB(...row(hz - 1), THREE.SRGBColorSpace);
      u.uGround.value.setRGB(...avg, THREE.SRGBColorSpace);
    } else {
      u.uZenith.value.set(this.scene.light.ambient).multiplyScalar(0.6);
      u.uHorizonSky.value.set(this.scene.atmosphere.fog);
      u.uGround.value.set(this.scene.atmosphere.fog).multiplyScalar(0.45);
    }
    this.renderer.setClearColor(u.uZenith.value);
    await this.buildRelief(tex, depth);
  }

  /**
   * Décor en relief : une grille dont chaque point est placé, le long du rayon de la caméra de
   * la scène, à la distance donnée par la carte de profondeur. Vue depuis la caméra de la scène,
   * l'image est identique ; dès qu'on bouge, les plans se décalent (parallaxe) et les entités
   * passent derrière les reliefs du décor.
   */
  async buildRelief(tex, depthPath) {
    if (this.relief) { this.scene3.remove(this.relief); this.relief.geometry.dispose(); this.relief = null; }
    this.projUniforms.uRelief.value = 0;
    this.projUniforms.map.value = tex;
    this.ground.position.y = 0;
    if (!tex || !depthPath) return;
    const img = await new Promise((resolve) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => resolve(null);
      i.src = this.resolveUrl(depthPath);
    });
    if (!img) return;
    const GW = 240, GH = Math.round(GW / (this.scene.width / this.scene.height));
    const cv = document.createElement("canvas");
    cv.width = GW + 1; cv.height = GH + 1;
    const g = cv.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, cv.width, cv.height);
    const px = g.getImageData(0, 0, cv.width, cv.height).data;
    const disp = new Float32Array(cv.width * cv.height);
    for (let i = 0; i < disp.length; i++) disp[i] = px[i * 4];
    const cam = this.scene.camera;
    const cal = calibrate(disp, cv.width, cv.height, cam);

    const sc = this.sceneCam;
    const pos = new Float32Array(cv.width * cv.height * 3), uv = new Float32Array(cv.width * cv.height * 2), zs = new Float32Array(cv.width * cv.height);
    const onGround = new Uint8Array(cv.width * cv.height);
    const v3 = new THREE.Vector3(), forward = new THREE.Vector3(0, 0, 1);
    for (let j = 0; j <= GH; j++) {
      for (let i = 0; i <= GW; i++) {
        const k = j * cv.width + i, u = i / GW, v = j / GH;
        const z = Math.min(depthAt(disp[k], v, cal, cam), MAX_DEPTH);
        v3.set(u * 2 - 1, 1 - v * 2, 0.5).unproject(sc).sub(sc.position).normalize();
        const t = z / v3.dot(forward); // z = profondeur le long de l'axe de visée
        pos[k * 3] = sc.position.x + v3.x * t; pos[k * 3 + 1] = sc.position.y + v3.y * t; pos[k * 3 + 2] = sc.position.z + v3.z * t;
        uv[k * 2] = u; uv[k * 2 + 1] = 1 - v;
        zs[k] = z;
        onGround[k] = Math.abs(z - groundDepth(v, cam)) < 1e-6 ? 1 : 0;
      }
    }
    // triangles, sauf à travers les ruptures de profondeur (bord d'un rocher devant le lointain)
    const idx = [];
    // un triangle qui relie un objet proche au fond lointain formerait une « toile » étirée : on le retire
    // (le sol plat et le lointain sont toujours gardés : leur profondeur varie vite près de l'horizon)
    const ok = (a, b, c) => {
      if (onGround[a] && onGround[b] && onGround[c]) return true;
      const lo = Math.min(zs[a], zs[b], zs[c]), hi = Math.max(zs[a], zs[b], zs[c]);
      return hi / lo < 1.08 || hi - lo < 0.25 || lo > 15; // au loin, une toile étirée se voit moins qu'un trou
    };
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
      const a = j * cv.width + i, b = a + 1, c = a + cv.width, d = c + 1;
      if (ok(a, c, b)) idx.push(a, c, b);
      if (ok(b, c, d)) idx.push(b, c, d);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    this.relief = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, fog: false, side: THREE.DoubleSide }));
    // Arrière-plan « rebouché » pour les trous laissés derrière les objets : on retire les objets
    // de l'image en prolongeant vers le bas ce qu'il y a juste au-dessus d'eux (le sol ou le ciel
    // qui continue derrière). Le sol et le dôme projettent cette image-là, sans recopier les objets.
    this.projUniforms.map.value = this.inpaintBackground(tex, zs, onGround, cv.width, cv.height, cam);
    this.projUniforms.uRelief.value = 0;
    this.relief.renderOrder = -0.5;
    this.relief.userData.calibration = cal;
    this.scene3.add(this.relief);
    this.ground.position.y = -0.03; // le sol projeté reste dessous (hors cadre), sans scintiller
  }

  inpaintBackground(tex, zs, onGround, gw, gh, cam) {
    const img = tex.image;
    const W = Math.min(1024, img.width), H = Math.round(W * img.height / img.width);
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, W, H);
    const d = g.getImageData(0, 0, W, H);
    const px = d.data;
    const isObject = (x, y) => {
      const i = Math.round((x / (W - 1)) * (gw - 1)), j = Math.round((y / (H - 1)) * (gh - 1)), k = j * gw + i;
      const zg = groundDepth(j / (gh - 1), cam);
      return !onGround[k] && zs[k] < Math.min(zg, MAX_DEPTH) * 0.92 && zs[k] < 60;
    };
    for (let x = 0; x < W; x++) {
      let r = -1, gg = 0, b = 0;
      for (let y = 0; y < H; y++) {
        const o = (y * W + x) * 4;
        if (isObject(x, y)) {
          if (r >= 0) { px[o] = r; px[o + 1] = gg; px[o + 2] = b; }
        } else { r = px[o]; gg = px[o + 1]; b = px[o + 2]; }
      }
    }
    g.putImageData(d, 0, 0);
    const out = new THREE.CanvasTexture(c);
    out.colorSpace = THREE.SRGBColorSpace;
    return out;
  }

  applyPost() {
    const P = this.scene.post, lens = this.scene.lens;
    this.bokeh.enabled = lens.aperture > 0.01;
    this.bokeh.uniforms.focus.value = lens.focus;
    this.bokeh.uniforms.aperture.value = lens.aperture * 0.0015;
    this.bokeh.uniforms.maxblur.value = 0.012 * Math.min(1, lens.aperture);
    this.bloom.enabled = P.bloom > 0.01;
    this.bloom.strength = P.bloom * 0.9;
    const u = this.grade.uniforms;
    u.uExposure.value = P.exposure;
    u.uContrast.value = P.contrast;
    u.uSaturation.value = P.saturation * (P.grade === "nuit" ? 0.7 : P.grade === "reve" ? 0.9 : 1);
    u.uSepia.value = P.grade === "sepia" ? 0.55 : 0;
    u.uVignette.value = P.vignette;
    u.uGrain.value = P.grain;
    const layers = GRADE_LAYERS[P.grade] || [];
    [[u.uM1, u.uC1, u.uA1], [u.uM2, u.uC2, u.uA2]].forEach(([m, c, a], i) => {
      const l = layers[i];
      m.value = l ? MODES[l[0]] : 0;
      if (l) c.value.set(l[1]);
      a.value = l ? l[2] : 0;
    });
  }

  async syncEntity(e) {
    const asset = this.assets[e.asset];
    const sig = `${asset?.model || ""}|${Object.values(asset?.animations || {}).join(",")}|${e.sprite}|${JSON.stringify(asset?.materials || {})}|${asset?.paint || ""}#${asset?.paint_rev || 0}`;
    let obj = this.entities.get(e.key);
    if (!obj || obj.sig !== sig) {
      // une construction est peut-être déjà en cours pour cette entité (réglages qui s'enchaînent)
      const pending = this.pending.get(e.key);
      if (pending?.sig === sig) {
        await pending.promise;
      } else {
        const promise = this.buildEntity(e, asset, sig);
        this.pending.set(e.key, { sig, promise });
        const built = await promise;
        if (this.pending.get(e.key)?.promise === promise) this.pending.delete(e.key);
        else { if (built) this.scene3.remove(built.blob); return; } // dépassée par une version plus récente
        const old = this.entities.get(e.key);
        if (old) this.scene3.remove(old.group, old.blob);
        if (!built) { this.entities.delete(e.key); return; }
        this.entities.set(e.key, built);
        this.scene3.add(built.group);
      }
      obj = this.entities.get(e.key);
      if (!obj) return;
    }
    this.placeEntity(this.scene.entities.find((x) => x.key === e.key) || e, obj);
  }

  async buildEntity(e, asset, sig) {
    const group = new THREE.Group();
    group.userData.key = e.key;
    const obj = { group, sig };
    const blob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: this.blob, transparent: true, depthWrite: false, fog: false }));
    blob.rotation.x = -Math.PI / 2;
    blob.renderOrder = 1;
    obj.blob = blob;
    this.scene3.add(blob);

    if (asset?.model) {
      const gltf = await this.model(asset.model);
      if (gltf) {
        // SkeletonUtils.clone : un personnage riggé garde son squelette (clone() le casserait)
        const m = SkeletonUtils.clone(gltf.scene);
        applyMaterials(m, asset.materials || {});
        enhanceHuman(m); // humain réaliste : peau diffusante, mèches adoucies
        if (asset.paint) {
          try {
            const res = await fetch(`${this.resolveUrl(asset.paint)}?v=${asset.paint_rev || 0}`);
            if (res.ok) deserializePaint(m, await res.arrayBuffer());
          } catch (err) { console.warn("peinture ignorée", err); }
        }
        m.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.userData.key = e.key; if (o.isSkinnedMesh) o.frustumCulled = false; } });
        // normaliser : pieds à l'origine, hauteur 1 (mise à l'échelle par l'entité)
        const box = new THREE.Box3().setFromObject(m);
        const size = box.getSize(new THREE.Vector3());
        const pivot = new THREE.Group();
        m.position.set(-(box.min.x + size.x / 2), -box.min.y, -(box.min.z + size.z / 2));
        pivot.add(m);
        pivot.scale.setScalar(1 / Math.max(size.y, 1e-3));
        group.add(pivot);
        obj.model = pivot;
        // animations : celles du modèle + celles des fichiers d'animation (même squelette)
        const clips = [...gltf.animations];
        for (const [name, path] of Object.entries(asset.animations || {})) {
          const a = await this.model(path);
          for (const c of a?.animations || []) {
            const clip = c.clone();
            clip.name = name;
            clips.push(clip);
          }
        }
        if (clips.length) {
          obj.mixer = new THREE.AnimationMixer(m);
          obj.clips = Object.fromEntries(clips.map((c) => [c.name, c]));
        }
        // expressions du visage (formes « expr_* ») et éléments souples qui ondulent au vent
        obj.exprMeshes = [];
        obj.windMeshes = [];
        let labels = {};
        m.traverse((o) => {
          if (o.userData?.expressions) labels = { ...labels, ...o.userData.expressions };
          if (!o.isMesh) return;
          if (o.morphTargetDictionary && Object.keys(o.morphTargetDictionary).some((k) => k.startsWith("expr_"))) obj.exprMeshes.push(o);
          if (/cheveux|cape|echarpe|écharpe|hair|cloak|scarf/i.test(`${o.name} ${o.parent?.name || ""}`)) obj.windMeshes.push(windify(o));
        });
        const exprs = [...new Set(obj.exprMeshes.flatMap((o) => Object.keys(o.morphTargetDictionary).filter((k) => k.startsWith("expr_"))))];
        obj.exprs = Object.fromEntries(exprs.map((k) => [k, labels[k] || EXPRESSIONS[k.slice(5)]?.label || k.slice(5)]));
        return obj;
      }
    }

    const tex = await this.texture(e.sprite);
    if (!tex) return null;
    const aspect = tex.image.width / tex.image.height;
    const geo = new THREE.PlaneGeometry(aspect, 1);
    geo.translate(0, 0.5, 0); // pieds en bas
    if (!tex.userData.relief) tex.userData.relief = reliefNormalMap(tex.image);
    const mat = new THREE.MeshStandardMaterial({
      map: tex, normalMap: tex.userData.relief, normalScale: new THREE.Vector2(1.4, 1.4),
      alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.9, metalness: 0,
    });
    const card = new THREE.Mesh(geo, mat);
    card.receiveShadow = false;
    card.userData.key = e.key;
    // porteur d'ombre : même silhouette, invisible, tourné vers la lumière
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: tex, alphaTest: 0.35, side: THREE.DoubleSide });
    const caster = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide }));
    caster.castShadow = true;
    caster.customDepthMaterial = depth;
    group.add(card, caster);
    obj.card = card;
    obj.caster = caster;
    obj.aspect = aspect;
    return obj;
  }

  /** Expressions du visage disponibles pour une entité : { expr_x: libellé }. */
  exprsOf(key) {
    return this.entities.get(key)?.exprs || {};
  }

  /** Durées des animations disponibles pour une entité (pour l'éditeur). */
  clipsOf(key) {
    const obj = this.entities.get(key);
    return obj?.clips ? Object.fromEntries(Object.entries(obj.clips).map(([n, c]) => [n, c.duration])) : {};
  }

  applyPose(e, obj) {
    // expression de base (une animation qui anime le visage la remplace pendant qu'elle joue)
    for (const mesh of obj.exprMeshes || []) {
      for (const [k, i] of Object.entries(mesh.morphTargetDictionary)) {
        if (k.startsWith("expr_")) mesh.morphTargetInfluences[i] = k === e.expression ? +(e.expressionAmount ?? 1) : 0;
      }
    }
    if (!obj.mixer) return;
    const name = e.animation && obj.clips[e.animation] ? e.animation : null;
    if (obj.playing !== name) {
      obj.mixer.stopAllAction();
      if (name) obj.mixer.clipAction(obj.clips[name]).play();
      obj.playing = name;
    }
    if (name && !this.animate) {
      const d = obj.clips[name].duration;
      obj.mixer.setTime(Math.min(Math.max(0, e.animTime || 0), d - 1e-3)); // la fin du curseur = dernière image, pas un retour au début
    }
    if (!name) obj.mixer.setTime(0);
  }

  setAnimate(on) {
    this.animate = on;
    this.clock = new THREE.Clock();
    if (!on && this.scene) for (const e of this.scene.entities) { const o = this.entities.get(e.key); if (o) this.applyPose(e, o); }
    this.requestRender();
  }

  placeEntity(e, obj) {
    this.applyPose(e, obj);
    const p = toThree(e.x, e.lift || 0, e.z);
    obj.group.position.copy(p);
    obj.group.scale.set(e.height * (e.flip ? -1 : 1), e.height, e.height);
    const yaw = THREE.MathUtils.degToRad(e.rotation || 0);
    if (obj.model) {
      obj.group.rotation.y = Math.PI + yaw; // un modèle « de face » regarde la caméra
    }
    this.orientCaster(obj, e);
    const w = (obj.aspect || 0.4) * e.height;
    obj.blob.scale.set(Math.max(w * 1.3, e.height * 0.45), Math.max(w * 1.3, e.height * 0.45) * 0.6, 1);
    obj.blob.position.set(p.x, 0.004, p.z);
    obj.blob.material.opacity = e.lift > 0.05 ? Math.max(0.15, 1 - e.lift / 2) : 1;
  }

  /** Le porteur d'ombre fait face à la lumière, quelle que soit l'orientation de la carte. */
  orientCaster(obj, e) {
    if (!obj.caster || !this.lightDir) return;
    const theta = Math.atan2(-this.lightDir.x, this.lightDir.z); // angle monde voulu
    const gy = obj.group.rotation.y;
    // monde = R(gy)·S·R(local) ; avec un retournement S(-1,1,1) l'angle local change de signe
    obj.caster.rotation.y = e?.flip ? gy - theta : theta - gy;
  }

  updateSelection() {
    const obj = this.selected && this.entities.get(this.selected);
    this.selBox.visible = !!obj && this.helpers !== false;
    if (obj) this.selBox.setFromObject(obj.card || obj.model);
  }

  setSelected(key) {
    this.selected = key;
    this.updateSelection();
    this.requestRender();
  }

  // ------------------------------------------------------------- picking
  ndc(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    return new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  }

  pick(clientX, clientY) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const targets = [...this.entities.values()].map((o) => o.card || o.model).filter(Boolean);
    const hit = ray.intersectObjects(targets, true)[0];
    let o = hit?.object;
    while (o && !o.userData.key) o = o.parent;
    return o?.userData.key || null;
  }

  /** Point du plan horizontal y sous le curseur, en coordonnées de la scène. */
  groundPoint(clientX, clientY, y = 0) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const p = new THREE.Vector3();
    if (!ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), p)) return null;
    return { x: -p.x, z: p.z };
  }

  // -------------------------------------------------------------- boucle
  requestRender() {
    this.dirty = true;
  }

  loop() {
    requestAnimationFrame(() => this.loop());
    if (this.controls.enabled) this.controls.update();
    if (this.animate && this.clock) {
      const dt = this.clock.getDelta();
      let any = false;
      for (const o of this.entities.values()) if (o.mixer && o.playing) { o.mixer.update(dt); any = true; }
      if (any) this.dirty = true;
    }
    if (this.windActive()) this.dirty = true;
    if (!this.dirty || !this.scene || !this.visible || this.recording) return;
    this.dirty = false;
    this.renderFrame();
  }

  /** Vrai si du vent souffle sur des éléments souples (il faut alors redessiner en continu). */
  windActive() {
    const w = this.scene?.forces?.wind;
    if (!w || Math.hypot(w.x || 0, w.z || 0) < 0.05) return false;
    for (const o of this.entities.values()) if (o.windMeshes?.length) return true;
    return false;
  }

  /** Vent de la scène dans le repère de chaque maillage souple (ondulation dans le shader). */
  updateWind() {
    const w = this.scene?.forces?.wind || {};
    const world = toThree(w.x || 0, 0, w.z || 0);
    const speed = world.length();
    const time = performance.now() / 1000;
    const inv = new THREE.Matrix4(), up = new THREE.Vector3();
    for (const o of this.entities.values()) for (const mesh of o.windMeshes || []) {
      const u = mesh.userData.wind;
      if (!u) continue;
      u.uWindTime.value = time;
      u.uWindSpeed.value = speed;
      if (speed < 0.05) { u.uWindAngle.value = 0; continue; }
      inv.copy(mesh.matrixWorld).invert();
      u.uWindDir.value.copy(world).normalize().transformDirection(inv); // directions dans le repère du maillage
      u.uWindUp.value.copy(up.set(0, 1, 0)).transformDirection(inv);
      // angle de soulèvement : ~20° à 5 m/s, ~60° à 15 m/s, plafonné à 80° (cape)
      let angle = Math.min(1.4, 0.075 * speed) * mesh.userData.windSouplesse;
      // une cape ou une écharpe ne traverse pas le corps : vent dans le dos (vers l'avant du
      // personnage, +Z du modèle) = le tissu reste plaqué, il ne garde que l'écart sur le côté
      const d = u.uWindDir.value;
      if (mesh.userData.windSouplesse >= 0.7 && d.z > 0) {
        angle *= 1 - 0.85 * d.z;
        d.z = 0;
        if (d.lengthSq() > 1e-4) d.normalize(); else angle = 0;
      }
      u.uWindAngle.value = angle;
    }
  }

  renderFrame() {
    // cartes tournées vers la caméra (rotation autour de l'axe vertical uniquement)
    const cam = this.camera;
    for (const [key, obj] of this.entities) {
      if (!obj.card) continue;
      const e = this.scene.entities.find((x) => x.key === key);
      const yaw = THREE.MathUtils.degToRad(e?.rotation || 0);
      obj.group.rotation.y = this.billboard
        ? Math.atan2(cam.position.x - obj.group.position.x, cam.position.z - obj.group.position.z) + yaw
        : Math.PI + yaw;
      this.orientCaster(obj, e);
    }
    this.updateSelection();
    this.updateWind();
    this.grade.uniforms.uTime.value = (this.grade.uniforms.uTime.value + 0.37) % 100;
    this.composer.render();
  }

  /**
   * Enregistre une vidéo WebM de la scène.
   * move : "orbit" (tour complet), "sweep" (balayage de 60°), "fixed" (caméra de la scène).
   * Les animations des personnages sont jouées pendant l'enregistrement.
   */
  async recordVideo({ seconds = 6, move = "sweep", fps = 30, width = 1280, onProgress, onFrame = null } = {}) {
    if (!window.MediaRecorder) throw new Error("Ce navigateur ne sait pas enregistrer de vidéo.");
    const prev = { size: this.renderer.getSize(new THREE.Vector2()), dpr: this.renderer.getPixelRatio(), free: this.free,
                   animate: this.animate, sel: this.selBox.visible, pos: this.freeCam.position.clone(), target: this.controls.target.clone() };
    const H = Math.round(width / (this.scene.width / this.scene.height) / 2) * 2;
    this.helpers = false;
    this.selBox.visible = false;
    this.recording = true;
    this.resize(width, H, 1, true); // la boucle normale ne dessine plus pendant l'enregistrement

    // trajectoire : autour du centre de la scène, à la hauteur des yeux
    const center = this.sceneBounds().setY(Math.max(0.8, this.scene.camera.height * 0.6));
    const start = this.sceneCam.position.clone();
    const radius = Math.hypot(start.x - center.x, start.z - center.z);
    const a0 = Math.atan2(start.x - center.x, start.z - center.z);
    const span = move === "orbit" ? Math.PI * 2 : move === "sweep" ? Math.PI / 3 : 0;
    this.free = move !== "fixed";
    this.controls.enabled = false;
    this.renderPass.camera = this.bokeh.camera = this.camera;
    const mixers = [...this.entities.values()].filter((o) => o.mixer && o.playing);
    // timeline : chaque image reçoit l'état de la scène à son instant (positions, caméra, poses)
    if (onFrame) this.animate = false;

    const stream = this.canvas.captureStream(fps);
    const type = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m));
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000 });
    const chunks = [];
    rec.ondataavailable = (ev) => ev.data.size && chunks.push(ev.data);
    const done = new Promise((r) => (rec.onstop = r));
    rec.start(250);

    await new Promise((resolve) => {
      const t0 = performance.now();
      let last = t0;
      const frame = (now) => {
        const t = Math.min(1, (now - t0) / (seconds * 1000));
        if (span) {
          // balayage : aller-retour doux ; tour : rotation régulière
          const a = move === "orbit" ? a0 + span * t : a0 + (span / 2) * Math.sin(t * Math.PI * 2);
          this.freeCam.position.set(center.x + Math.sin(a) * radius, start.y, center.z + Math.cos(a) * radius);
          this.freeCam.lookAt(center);
          this.freeCam.updateMatrixWorld();
        }
        const dt = (now - last) / 1000;
        last = now;
        if (onFrame) {
          const view = onFrame(t * seconds);
          if (view) {
            this.scene = view;
            this.applyCamera();
            this.applyBackdrop();
            for (const e of view.entities) { const o = this.entities.get(e.key); if (o) this.placeEntity(e, o); }
          }
        } else for (const o of mixers) o.mixer.update(dt);
        this.renderFrame();
        onProgress?.(t);
        if (t < 1) requestAnimationFrame(frame);
        else resolve();
      };
      requestAnimationFrame(frame);
    });
    rec.stop();
    await done;

    // remettre l'éditeur comme avant
    this.recording = false;
    this.animate = prev.animate;
    this.free = prev.free;
    this.controls.enabled = prev.free;
    this.freeCam.position.copy(prev.pos);
    this.controls.target.copy(prev.target);
    this.renderPass.camera = this.bokeh.camera = this.camera;
    this.helpers = true;
    const d = this.displaySize || { w: prev.size.x, h: prev.size.y, dpr: prev.dpr };
    this.resize(d.w, d.h, d.dpr);
    this.selBox.visible = prev.sel;
    if (this.scene) for (const e of this.scene.entities) { const o = this.entities.get(e.key); if (o) { o.playing = undefined; this.applyPose(e, o); } }
    this.requestRender();
    return new Blob(chunks, { type: "video/webm" });
  }

  /** Rendu pleine résolution (caméra active), renvoie un PNG. */
  async exportPNG() {
    const prev = { size: this.renderer.getSize(new THREE.Vector2()), dpr: this.renderer.getPixelRatio(), sel: this.selBox.visible };
    const W = this.scene.width, H = this.scene.height;
    this.selBox.visible = false;
    this.helpers = false;
    this.recording = true;
    this.resize(W, H, 1, true);
    this.renderFrame();
    const blob = await new Promise((r) => this.canvas.toBlob(r, "image/png"));
    this.recording = false;
    this.helpers = true;
    const d = this.displaySize || { w: prev.size.x, h: prev.size.y, dpr: prev.dpr };
    this.resize(d.w, d.h, d.dpr);
    this.selBox.visible = prev.sel;
    this.requestRender();
    return blob;
  }
}
