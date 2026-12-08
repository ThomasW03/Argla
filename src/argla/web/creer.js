// Page « Créer un personnage 3D » : formulaire des créations procédurales (humain réaliste
// MakeHuman, humain stylisé, dragon) avec aperçu 3D en direct, puis enregistrement comme asset
// (modèle .glb animé + sprite). Avec ?asset=<id> : modifie une création existante.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { KINDS, toGLB, toSprite } from "./engine/procedural/index.js";
import { photoStudio, enhanceHuman } from "./engine/photoreal.js";
import { appendCustomClips } from "./engine/poseClips.js";
import { initExtras } from "./creerExtras.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const params = new URLSearchParams(location.search);
const editId = params.get("asset");
let editAsset = null;

function status(msg, error = false) {
  $("#c-status").textContent = msg;
  $("#c-status").className = `status ${error ? "error" : ""}`;
}

async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    method: opts.method || "GET",
    headers: { "Content-Type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || res.statusText);
  return res.json();
}

async function upload(url, body) {
  const res = await fetch(url, { method: "POST", body });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || res.statusText);
  return res.json();
}

// ------------------------------------------------------------------ formulaire
let kindKey = "realiste";
let options = {};
const kind = () => KINDS[kindKey];

$("#c-kind").innerHTML = Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join("");

function fieldHtml(f, i) {
  const v = options[f.key];
  const id = `f-${f.key}`;
  if (f.type === "heading") return `${i ? "</fieldset>" : ""}<fieldset><legend>${esc(f.label)}</legend>`;
  if (f.type === "range") {
    return `<div class="field"><label for="${id}">${esc(f.label)}</label><input type="range" id="${id}" data-f="${f.key}" min="${f.min}" max="${f.max}" step="${f.step}" value="${esc(v)}"><output for="${id}" class="val">${esc(v)}${f.unit ? " " + f.unit : ""}</output></div>`;
  }
  if (f.type === "color") {
    return `<div class="field wide"><label for="${id}">${esc(f.label)}</label><input type="color" id="${id}" data-f="${f.key}" value="${esc(v)}"></div>`
      + (f.swatches ? `<div class="swatches" role="group" aria-label="${esc(f.label)} : nuances proposées">${f.swatches.map((c) => `<button type="button" data-sw="${f.key}" data-c="${c}" style="background:${c}" aria-label="${c}" title="${c}"></button>`).join("")}</div>` : "");
  }
  if (f.type === "select") {
    return `<div class="field wide"><label for="${id}">${esc(f.label)}</label><select id="${id}" data-f="${f.key}">${Object.entries(f.options).map(([k, l]) => `<option value="${k}" ${k === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div>`;
  }
  if (f.type === "checkbox") return `<div class="field wide"><span></span><label><input type="checkbox" id="${id}" data-f="${f.key}" ${v ? "checked" : ""}> ${esc(f.label)}</label></div>`;
  return "";
}

function renderFields() {
  const fields = kind().fields;
  let html = fields.map(fieldHtml).join("");
  if (fields.some((f) => f.type === "heading")) html = (fields[0].type === "heading" ? "" : "<fieldset><legend>Corps</legend>") + html + "</fieldset>";
  $("#c-fields").innerHTML = html;
  $("#c-fields").querySelectorAll("[data-f]").forEach((el) => el.addEventListener("input", () => {
    const f = fields.find((x) => x.key === el.dataset.f);
    options[f.key] = el.type === "checkbox" ? el.checked : el.type === "range" ? +el.value : el.value;
    if (el.type === "range") el.nextElementSibling.textContent = `${el.value}${f.unit ? " " + f.unit : ""}`;
    rebuildSoon();
  }));
  $("#c-fields").querySelectorAll("[data-sw]").forEach((b) => b.addEventListener("click", () => {
    options[b.dataset.sw] = b.dataset.c;
    $(`#f-${b.dataset.sw}`).value = b.dataset.c;
    rebuildSoon();
  }));
}

function setKind(k, opts = null) {
  kindKey = k;
  $("#c-kind").value = k;
  options = { ...kind().defaults, ...(opts || {}) };
  if (!editAsset) $("#c-name").value = kind().name || "";
  renderFields();
  extras?.render();
  rebuildSoon(0);
}

$("#c-kind").addEventListener("change", (e) => setKind(e.target.value));
$("#c-reset").addEventListener("click", () => setKind(kindKey));
$("#c-random").addEventListener("click", () => {
  for (const f of kind().fields) {
    if (f.type === "range") {
      const n = Math.round((f.min + Math.random() * (f.max - f.min)) / f.step) * f.step;
      options[f.key] = +n.toFixed(4);
    } else if (f.type === "select") {
      const keys = Object.keys(f.options);
      options[f.key] = keys[Math.floor(Math.random() * keys.length)];
    } else if (f.type === "color" && f.swatches) options[f.key] = f.swatches[Math.floor(Math.random() * f.swatches.length)];
  }
  renderFields();
  rebuildSoon(0);
});

// calques, expressions, bibliothèque, image de référence (humain réaliste)
let extras = null;
function initExtrasOnce() {
  extras ||= initExtras({
    box: $("#c-extras"),
    kind: () => kindKey,
    options: () => options,
    set: (k, v, rebuild = true) => { options[k] = v; if (rebuild) rebuildSoon(); },
    rebuild: (d = 250) => rebuildSoon(d),
    render: renderFields,
    fields: () => kind().fields,
    status: (m, e) => status(m, e),
    model: () => model,
    api,
    name: () => $("#c-name").value.trim(),
    load: (o) => { options = { ...kind().defaults, ...o }; renderFields(); extras.render(); rebuildSoon(0); },
  });
}

// ------------------------------------------------------------------ aperçu 3D
const view = $("#p-view");
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.domElement.setAttribute("role", "img");
renderer.domElement.setAttribute("aria-label", "Aperçu 3D du personnage");
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
// fond de studio photo : gris dégradé (cyclo), plus clair en haut, ne rivalise pas avec la peau
scene.background = (() => {
  const c = document.createElement("canvas");
  c.width = 4; c.height = 256;
  const g = c.getContext("2d"), grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, "#9a9ca3"); grad.addColorStop(0.65, "#6f7178"); grad.addColorStop(1, "#4b4c52");
  g.fillStyle = grad; g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();
const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 200);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
// sol de studio opaque (l'occlusion ambiante ne marche pas sur un sol transparent), fondu dans
// le fond par un brouillard de la même couleur
const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 64), new THREE.MeshStandardMaterial({ color: "#6f7178", roughness: 1 }));
scene.fog = new THREE.Fog("#7d7f86", 5, 16);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

let studio = null, simple = null;
function lighting(photo) {
  if (photo && !studio) {
    if (simple) { scene.remove(...simple); simple = null; }
    studio = photoStudio(renderer, scene, camera);
  } else if (!photo && !simple) {
    if (studio) { scene.remove(...Object.values(studio.lights)); studio = null; }
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = true;
    scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.8;
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(3, 7, 6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    simple = [sun];
    scene.add(sun);
  }
  resize();
}

function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  studio?.setSize(w, h);
}
new ResizeObserver(resize).observe(view);

let model = null, mixer = null, height = 1.7, azimuth = 0;
function frameCamera() {
  const mode = $("#p-frame").value;
  const ty = mode === "face" ? 0.92 : mode === "bust" ? 0.8 : 0.52;
  const span = mode === "face" ? 0.22 : mode === "bust" ? 0.5 : 1.15;
  const dist = (height * span) / Math.tan(THREE.MathUtils.degToRad(15));
  const a = THREE.MathUtils.degToRad(azimuth);
  controls.target.set(0, height * ty, 0);
  camera.position.set(Math.sin(a) * dist, height * ty + (mode === "full" ? height * 0.08 : 0), Math.cos(a) * dist);
  controls.update();
}

let timer = 0, building = 0;
function rebuildSoon(delay = 250) {
  clearTimeout(timer);
  timer = setTimeout(rebuild, delay);
}

async function rebuild() {
  const id = ++building;
  status("Construction de l'aperçu…");
  try {
    await kind().prepare?.(options);
    if (id !== building) return;
    const obj = kind().build(options);
    if (model) {
      scene.remove(model);
      model.traverse((o) => o.geometry?.dispose());
    }
    model = obj;
    model.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; if (o.isSkinnedMesh) o.frustumCulled = false; } });
    enhanceHuman(model);
    scene.add(model);
    lighting(kindKey === "realiste");
    const first = height === 1.7 && !rebuild.done;
    height = new THREE.Box3().setFromObject(model).max.y || 1.7;
    if (first) { frameCamera(); rebuild.done = true; }
    const anims = (model.animations || []).map((c) => c.name);
    const cur = $("#p-anim").value;
    $("#p-anim").innerHTML = `<option value="">Pose de base</option>${anims.map((n) => `<option ${n === cur ? "selected" : ""}>${esc(n)}</option>`).join("")}`;
    playAnim();
    status("");
  } catch (err) {
    status(err.message, true);
  }
}

function playAnim() {
  mixer = null;
  const clip = (model?.animations || []).find((c) => c.name === $("#p-anim").value);
  if (clip) { mixer = new THREE.AnimationMixer(model); mixer.clipAction(clip).play(); }
}
$("#p-anim").addEventListener("change", playAnim);
$("#p-frame").addEventListener("change", frameCamera);
document.querySelectorAll("[data-az]").forEach((b) => b.addEventListener("click", () => {
  azimuth = +b.dataset.az;
  document.querySelectorAll("[data-az]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  frameCamera();
}));

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = clock.getDelta();
  mixer?.update(dt);
  if ($("#p-turn").checked && model) model.rotation.y += dt * (reduced ? 0.15 : 0.5);
  controls.update();
  studio ? studio.render() : renderer.render(scene, camera);
});

// ------------------------------------------------------------------ enregistrement
$("#c-create").addEventListener("click", async (ev) => {
  const btn = ev.target;
  btn.disabled = true;
  try {
    status("Construction du modèle final…");
    await kind().prepare?.(options);
    const obj = kind().build(options);
    // animations faites à la main (page « Poses et animations ») : réappliquées au nouveau squelette
    appendCustomClips(obj, editAsset?.custom_clips);
    const [glb, sprite] = await Promise.all([toGLB(obj), toSprite(obj)]);
    const clips = Object.fromEntries((obj.animations || []).map((c) => [c.name, +c.duration.toFixed(3)]));
    const name = $("#c-name").value.trim() || kind().name || "Création";
    let id = editAsset?.id;
    if (editAsset?.paint && !confirm("La peinture de ce modèle ne correspondra plus au nouveau modèle et sera retirée. Continuer ?")) { status(""); return; }
    if (!id) id = (await api("/assets", { method: "POST", body: { type: "personnage", name, description: `${kind().label} — création procédurale (Argla)` } })).id;
    status("Enregistrement du modèle…");
    await api(`/assets/${encodeURIComponent(id)}`, { method: "PUT", body: { height: options.height || 1.7, procedural: { kind: kindKey, options } } });
    await upload(`/api/assets/${encodeURIComponent(id)}/model`, glb);
    if (editAsset?.paint) await api(`/assets/${encodeURIComponent(id)}/paint`, { method: "DELETE" });
    await upload(`/api/assets/${encodeURIComponent(id)}/sprites/upload?${editAsset ? "replace=true&" : ""}pose=debout`, sprite);
    editAsset = await api(`/assets/${encodeURIComponent(id)}`, { method: "PUT", body: { clips, model_source: { provider: "procédural", kind: kindKey, rigged: Object.keys(clips).length > 0 } } });
    history.replaceState(null, "", `/creer?asset=${encodeURIComponent(id)}`);
    btn.textContent = "Mettre à jour le personnage";
    status(`« ${editAsset.name} » enregistré dans la bibliothèque. Retournez aux scènes pour le placer ; « Sprites depuis la 3D » donne ses vues en pixel art, anime ou réaliste.`);
  } catch (err) {
    status(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

// ------------------------------------------------------------------ démarrage
initExtrasOnce();
if (editId) {
  try {
    editAsset = await api(`/assets/${encodeURIComponent(editId)}`);
    if (!editAsset.procedural || !KINDS[editAsset.procedural.kind]) throw new Error("Cet asset n'est pas une création procédurale.");
    $("#c-title").textContent = `Modifier « ${editAsset.name} »`;
    document.title = `Argla — modifier ${editAsset.name}`;
    $("#c-name").value = editAsset.name;
    $("#c-name").disabled = true;
    $("#c-kind").disabled = true;
    $("#c-create").textContent = "Mettre à jour le personnage";
    setKind(editAsset.procedural.kind, editAsset.procedural.options);
  } catch (err) {
    editAsset = null;
    status(err.message, true);
    setKind("realiste");
  }
} else setKind(KINDS.realiste ? "realiste" : Object.keys(KINDS)[0]);
