// Page « Poses et animations » : animer un personnage 3D os par os (façon mode Pose de Blender).
// Chaque modification d'un os pose une clé (pose entière) à l'instant affiché ; l'animation est
// interpolée entre les clés, enregistrée dans l'asset (custom_clips, pour survivre à une
// reconstruction du personnage) et ajoutée au fichier .glb, où toute l'appli la retrouve :
// scènes 3D, vidéo, « Sprites depuis la 3D », et Blender ou un moteur de jeu.

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { photoStudio, enhanceHuman } from "./engine/photoreal.js";
import { applyMaterials } from "./engine/materials/apply.js";
import { toGLB } from "./engine/procedural/index.js";
import { BONE_LABELS, mirrorName, rigOf, restPose, capture, sample, applyPose, applyFace, appendCustomClips } from "./engine/poseClips.js";
import { POSTURES, postureKey } from "./engine/postures.js";
import { EXPRESSIONS } from "./engine/procedural/expressions.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fileUrl = (p) => `/files/${p}`;
const fmt = (t) => `${t.toFixed(2).replace(".", ",")} s`;
const NEW = "__new__";

function status(msg, error = false) {
  $("#k-status").textContent = msg;
  $("#k-status").className = `status ${error ? "error" : ""}`;
}
async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    method: opts.method || "GET", headers: { "Content-Type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || res.statusText);
  return res.json();
}

// ------------------------------------------------------------------ scène 3D
const view = $("#p-view");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.domElement.setAttribute("role", "img");
renderer.domElement.setAttribute("aria-label", "Aperçu 3D du personnage dans la pose en cours");
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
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
scene.fog = new THREE.Fog("#7d7f86", 5, 16);
const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 64), new THREE.MeshStandardMaterial({ color: "#6f7178", roughness: 1 }));
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);
const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 200);
const studio = photoStudio(renderer, scene, camera);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.enableDamping = true;
const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.setMode("rotate");
gizmo.setSpace("local");
gizmo.setSize(0.7);
scene.add(gizmo.getHelper());

function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  studio.setSize(w, h);
}
new ResizeObserver(resize).observe(view);

let height = 1.7, azimuth = 0;
function frameCamera() {
  const dist = (height * 1.15) / Math.tan(THREE.MathUtils.degToRad(15));
  const a = THREE.MathUtils.degToRad(azimuth);
  orbit.target.set(0, height * 0.52, 0);
  camera.position.set(Math.sin(a) * dist, height * 0.6, Math.cos(a) * dist);
  orbit.update();
}
document.querySelectorAll("[data-az]").forEach((b) => b.addEventListener("click", () => {
  azimuth = +b.dataset.az;
  document.querySelectorAll("[data-az]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  frameCamera();
}));

// ------------------------------------------------------------------ état
const loader = new GLTFLoader();
let asset = null, model = null, rig = null, builtin = []; // builtin : AnimationClip du fichier
let custom = {}; // animations faites à la main de l'asset
let clipName = NEW, clip = { duration: 2, loop: true, keys: [] };
let time = 0, playing = false, selected = null, dragging = false;
let face = {}; // expressions à l'instant affiché : { expr_x: poids }
let userPostures = []; // bibliothèque « postures » : [{ id, name, file, def }]

// ------------------------------------------------------------------ chargement
async function loadAssetList() {
  const list = (await api("/assets")).filter((a) => a.model && a.type !== "decor");
  const want = new URLSearchParams(location.search).get("asset");
  $("#k-asset").innerHTML = list.length
    ? list.map((a) => `<option value="${esc(a.id)}" ${a.id === want ? "selected" : ""}>${esc(a.name)}</option>`).join("")
    : `<option value="">Aucun personnage avec modèle 3D</option>`;
  if (list.length) await loadAsset($("#k-asset").value);
  else status("Créez d'abord un personnage 3D (page « Créer un personnage 3D »).", true);
}

async function loadAsset(id) {
  status("Chargement du modèle…");
  asset = await api(`/assets/${encodeURIComponent(id)}`);
  const gltf = await loader.loadAsync(`${fileUrl(asset.model)}?t=${Date.now()}`);
  if (model) { scene.remove(model); gizmo.detach(); }
  model = gltf.scene;
  model.traverse((o) => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; o.frustumCulled = false; } });
  applyMaterials(model, asset.materials || {});
  enhanceHuman(model);
  scene.add(model);
  rig = rigOf(model);
  if (!rig.names.length) { status("Ce modèle n'a pas de squelette : il ne peut pas être posé.", true); return; }
  custom = JSON.parse(JSON.stringify(asset.custom_clips || {}));
  builtin = gltf.animations;
  height = new THREE.Box3().setFromObject(model).max.y || 1.7;
  frameCamera();
  history.replaceState(null, "", `/poses?asset=${encodeURIComponent(id)}`);
  renderClipSelects();
  openClip(Object.keys(custom)[0] || NEW);
  renderBones();
  renderFace();
  select(rig.names.includes("BrasD") ? "BrasD" : rig.names[0]);
  status("");
}
$("#k-asset").addEventListener("change", (e) => loadAsset(e.target.value).catch((err) => status(err.message, true)));

function renderClipSelects() {
  $("#k-clip").innerHTML = `<option value="${NEW}">Nouvelle animation</option>`
    + Object.keys(custom).map((n) => `<option ${n === clipName ? "selected" : ""}>${esc(n)}</option>`).join("");
  $("#k-src").innerHTML = builtin.map((c) => `<option>${esc(c.name)}</option>`).join("") || `<option value="">(aucune)</option>`;
}

function openClip(name) {
  clipName = name;
  clip = name === NEW ? { duration: 2, loop: true, keys: [] } : JSON.parse(JSON.stringify(custom[name]));
  $("#k-clip").value = name;
  $("#k-name").value = name === NEW ? "" : name;
  $("#k-dur").value = clip.duration;
  $("#k-loop").checked = clip.loop !== false;
  $("#k-delete").disabled = name === NEW;
  setTime(0);
}
$("#k-clip").addEventListener("change", (e) => openClip(e.target.value));
$("#k-dur").addEventListener("input", (e) => {
  clip.duration = Math.max(0.1, +e.target.value || 2);
  clip.keys = clip.keys.filter((k) => k.t <= clip.duration + 1e-6);
  setTime(Math.min(time, clip.duration));
});
$("#k-loop").addEventListener("change", (e) => { clip.loop = e.target.checked; refresh(); });

// ------------------------------------------------------------------ os
const ORDER = Object.keys(BONE_LABELS);
const label = (n) => BONE_LABELS[n] || n;
function renderBones() {
  const names = [...rig.names].sort((a, b) => (ORDER.indexOf(a) + 1 || 999) - (ORDER.indexOf(b) + 1 || 999));
  $("#k-bones").innerHTML = names.map((n) => `<li><button type="button" class="bone-btn" data-bone="${esc(n)}" aria-pressed="false">${esc(label(n))}</button></li>`).join("");
  $("#k-bones").querySelectorAll("[data-bone]").forEach((b) => b.addEventListener("click", () => select(b.dataset.bone)));
}

function select(name) {
  selected = name;
  $("#k-bones").querySelectorAll("[data-bone]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.bone === name)));
  $("#k-bone-title").textContent = `Os choisi : ${label(name)}`;
  $("#k-bone-mirror").disabled = !mirrorName(name) || !rig.bones[mirrorName(name)];
  if ($("#k-gizmo").checked) gizmo.attach(rig.bones[name]); else gizmo.detach();
  renderSliders();
}
$("#k-gizmo").addEventListener("change", () => select(selected));

const AXES = [["x", "Pencher (axe X)"], ["y", "Tourner (axe Y)"], ["z", "Incliner (axe Z)"]];
const MOVES = [["y", "Monter / descendre", 0.6], ["z", "Avancer / reculer", 0.6], ["x", "Gauche / droite", 0.6]];
function deltaEuler(name) {
  const d = rig.rest[name].clone().invert().multiply(rig.bones[name].quaternion);
  return new THREE.Euler().setFromQuaternion(d, "XYZ");
}
function renderSliders() {
  if (!selected) return;
  const e = deltaEuler(selected);
  let html = AXES.map(([k, l]) => {
    const v = Math.round(THREE.MathUtils.radToDeg(e[k]));
    return `<label class="field"><span>${l}</span><input type="range" min="-180" max="180" step="1" value="${v}" data-rot="${k}" aria-valuetext="${v} degrés"><output>${v}°</output></label>`;
  }).join("");
  if (selected === rig.hips) {
    const p = rig.bones[selected].position.clone().sub(rig.hipsRest);
    const scale = rig.bones[selected].parent ? new THREE.Vector3().setFromMatrixScale(rig.bones[selected].parent.matrixWorld).y || 1 : 1;
    html += MOVES.map(([k, l, r]) => {
      const v = +(p[k] * scale).toFixed(2);
      return `<label class="field"><span>${l}</span><input type="range" min="${-r}" max="${r}" step="0.01" value="${v}" data-move="${k}" data-scale="${scale}" aria-valuetext="${v} mètre"><output>${v} m</output></label>`;
    }).join("");
  }
  $("#k-sliders").innerHTML = html;
  $("#k-sliders").querySelectorAll("[data-rot]").forEach((el) => el.addEventListener("input", () => {
    const vals = Object.fromEntries([...$("#k-sliders").querySelectorAll("[data-rot]")].map((s) => [s.dataset.rot, THREE.MathUtils.degToRad(+s.value)]));
    const d = new THREE.Quaternion().setFromEuler(new THREE.Euler(vals.x, vals.y, vals.z, "XYZ"));
    rig.bones[selected].quaternion.copy(rig.rest[selected]).multiply(d);
    el.nextElementSibling.textContent = `${el.value}°`;
    el.setAttribute("aria-valuetext", `${el.value} degrés`);
    keyHere();
  }));
  $("#k-sliders").querySelectorAll("[data-move]").forEach((el) => el.addEventListener("input", () => {
    const b = rig.bones[selected];
    b.position[el.dataset.move] = rig.hipsRest[el.dataset.move] + +el.value / +el.dataset.scale;
    el.nextElementSibling.textContent = `${el.value} m`;
    el.setAttribute("aria-valuetext", `${el.value} mètre`);
    keyHere();
  }));
}

$("#k-bone-reset").addEventListener("click", () => {
  rig.bones[selected].quaternion.copy(rig.rest[selected]);
  if (selected === rig.hips) rig.bones[selected].position.copy(rig.hipsRest);
  keyHere(); renderSliders();
});
/** Rotation miroir (plan gauche/droite) d'un delta : (x, -y, -z, w). */
const mirrorQ = (d) => new THREE.Quaternion(d.x, -d.y, -d.z, d.w);
$("#k-bone-mirror").addEventListener("click", () => {
  const other = mirrorName(selected);
  const d = rig.rest[selected].clone().invert().multiply(rig.bones[selected].quaternion);
  rig.bones[other].quaternion.copy(rig.rest[other]).multiply(mirrorQ(d));
  keyHere();
  status(`${label(selected)} copié sur ${label(other)}.`);
});
$("#k-pose-reset").addEventListener("click", () => { restPose(rig); face = {}; applyFace(rig, face); syncFace(); keyHere(); renderSliders(); });
$("#k-pose-mirror").addEventListener("click", () => {
  const deltas = Object.fromEntries(rig.names.map((n) => [n, rig.rest[n].clone().invert().multiply(rig.bones[n].quaternion)]));
  for (const n of rig.names) {
    const src = mirrorName(n) && deltas[mirrorName(n)] ? mirrorName(n) : n;
    rig.bones[n].quaternion.copy(rig.rest[n]).multiply(mirrorQ(deltas[src]));
  }
  if (rig.hips) { const b = rig.bones[rig.hips]; b.position.x = rig.hipsRest.x - (b.position.x - rig.hipsRest.x); }
  keyHere(); renderSliders();
});

// ------------------------------------------------------------------ visage (expressions)
const exprLabel = (e) => {
  const key = e.replace(/^expr_/, "");
  let lab = EXPRESSIONS[key]?.label;
  model?.traverse((o) => { if (!lab && o.userData?.expressions?.[e]) lab = o.userData.expressions[e]; });
  return lab || key;
};
function renderFace() {
  $("#k-face-box").hidden = !rig.exprs.length;
  $("#k-face").innerHTML = rig.exprs.map((e) => `<label class="field"><span>${esc(exprLabel(e))}</span><input type="range" min="0" max="1" step="0.05" value="0" data-expr="${esc(e)}" aria-valuetext="0 %"><output>0 %</output></label>`).join("");
  $("#k-face").querySelectorAll("[data-expr]").forEach((el) => el.addEventListener("input", () => {
    face[el.dataset.expr] = +el.value;
    applyFace(rig, face);
    const pct = `${Math.round(el.value * 100)} %`;
    el.nextElementSibling.textContent = pct;
    el.setAttribute("aria-valuetext", pct);
    keyHere();
  }));
}
function syncFace() {
  $("#k-face").querySelectorAll("[data-expr]").forEach((el) => {
    const w = face[el.dataset.expr] || 0, pct = `${Math.round(w * 100)} %`;
    el.value = w; el.nextElementSibling.textContent = pct; el.setAttribute("aria-valuetext", pct);
  });
}
$("#k-face-reset").addEventListener("click", () => { face = {}; applyFace(rig, face); syncFace(); keyHere(); });

// ------------------------------------------------------------------ postures
async function loadPostures() {
  const items = await api("/library/postures").catch(() => []);
  userPostures = (await Promise.all(items.map(async (it) => {
    try { return { ...it, def: await (await fetch(`${fileUrl(it.file)}?t=${Date.now()}`)).json() }; } catch { return null; }
  }))).filter(Boolean);
  renderPostures();
}
function renderPostures(selectedValue) {
  $("#k-posture").innerHTML = `<optgroup label="Prêtes à l'emploi">${Object.entries(POSTURES).map(([k, v]) => `<option value="b:${k}">${esc(v.label)}</option>`).join("")}</optgroup>`
    + (userPostures.length ? `<optgroup label="Mes postures">${userPostures.map((u) => `<option value="u:${esc(u.id)}">${esc(u.name)}</option>`).join("")}</optgroup>` : "");
  if (selectedValue) $("#k-posture").value = selectedValue;
  $("#k-posture-del").disabled = !$("#k-posture").value.startsWith("u:");
}
$("#k-posture").addEventListener("change", () => { $("#k-posture-del").disabled = !$("#k-posture").value.startsWith("u:"); });
const postureDef = (v) => (v.startsWith("b:") ? POSTURES[v.slice(2)] : userPostures.find((u) => u.id === v.slice(2))?.def);
$("#k-posture-apply").addEventListener("click", () => {
  const def = postureDef($("#k-posture").value);
  if (!def || !rig) return;
  const k = postureKey(def, rig);
  restPose(rig);
  applyPose(rig, { q: Object.fromEntries(Object.entries(k.q).map(([n, a]) => [n, new THREE.Quaternion().fromArray(a)])), p: new THREE.Vector3().fromArray(k.p), m: null });
  face = { ...k.m };
  applyFace(rig, face);
  keyHere(); renderSliders(); syncFace();
  status(`Posture « ${$("#k-posture").selectedOptions[0].textContent} » appliquée à ${fmt(time)}.`);
});
const currentPose = () => {
  const { q, p } = capture(rig);
  return { format: "argla-posture", version: 1, q, p, m: Object.fromEntries(Object.entries(face).filter(([, w]) => w > 1e-3)) };
};
async function addPosture(name, def) {
  const res = await fetch(`/api/library/postures?name=${encodeURIComponent(name)}&ext=.json`, { method: "POST", body: new Blob([JSON.stringify(def)], { type: "application/json" }) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || res.statusText);
  const item = await res.json();
  await loadPostures();
  renderPostures(`u:${item.id}`);
  return item;
}
$("#k-posture-save").addEventListener("click", async () => {
  const name = prompt("Nom de la posture :", "Ma posture");
  if (!name?.trim()) return;
  try { await addPosture(name.trim(), currentPose()); status(`Posture « ${name.trim()} » enregistrée dans la bibliothèque.`); } catch (err) { status(err.message, true); }
});
$("#k-posture-del").addEventListener("click", async () => {
  const v = $("#k-posture").value;
  if (!v.startsWith("u:")) return;
  const u = userPostures.find((x) => x.id === v.slice(2));
  if (!u || !confirm(`Supprimer la posture « ${u.name} » ?`)) return;
  try { await api(`/library/postures/${encodeURIComponent(u.id)}`, { method: "DELETE" }); await loadPostures(); status("Posture supprimée."); } catch (err) { status(err.message, true); }
});
$("#k-posture-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const def = JSON.parse(await file.text());
    if (!def || typeof def !== "object" || (!def.q && !def.deg)) throw new Error("Ce fichier n'est pas une posture Argla (il faut « q » ou « deg »).");
    await addPosture(def.name || file.name.replace(/\.json$/i, ""), def);
    status(`Posture « ${file.name} » importée.`);
  } catch (err) { status(err.message, true); }
});
$("#k-posture-export").addEventListener("click", () => {
  if (!rig) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(currentPose(), null, 2)], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: "posture.json" });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

// clic sur le modèle : l'os le plus proche du point touché
const ray = new THREE.Raycaster(), down = new THREE.Vector2();
renderer.domElement.addEventListener("pointerdown", (e) => down.set(e.clientX, e.clientY));
renderer.domElement.addEventListener("pointerup", (e) => {
  if (!model || dragging || down.distanceTo(new THREE.Vector2(e.clientX, e.clientY)) > 4) return;
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const hit = ray.intersectObject(model, true)[0];
  if (!hit) return;
  // distance au segment os -> premier enfant (un point du bras appartient au bras, pas au coude)
  const a = new THREE.Vector3(), b = new THREE.Vector3(), seg = new THREE.Line3(), q = new THREE.Vector3();
  let best = null, bestD = Infinity;
  for (const n of rig.names) {
    const bone = rig.bones[n];
    bone.getWorldPosition(a);
    const child = bone.children.find((c) => c.isBone);
    if (child) child.getWorldPosition(b); else b.copy(a);
    seg.set(a, b).closestPointToPoint(hit.point, true, q);
    const d = q.distanceTo(hit.point);
    if (d < bestD) { bestD = d; best = n; }
  }
  if (best) select(best);
});

gizmo.addEventListener("dragging-changed", (e) => {
  dragging = e.value;
  orbit.enabled = !e.value;
  if (!e.value) { keyHere(); renderSliders(); }
});
gizmo.addEventListener("objectChange", () => {
  if (!selected) return;
  const e = deltaEuler(selected);
  $("#k-sliders").querySelectorAll("[data-rot]").forEach((s) => {
    const v = Math.round(THREE.MathUtils.radToDeg(e[s.dataset.rot]));
    s.value = v; s.nextElementSibling.textContent = `${v}°`;
  });
});

// ------------------------------------------------------------------ clés et chronologie
const EPS = 1 / 60;
const keyAt = (t) => clip.keys.findIndex((k) => Math.abs(k.t - t) < EPS);
/** Pose une clé (pose entière) à l'instant affiché, ou met à jour celle qui y est. */
function keyHere() {
  const k = { t: +time.toFixed(3), ...capture(rig) };
  const m = Object.fromEntries(Object.entries(face).filter(([, w]) => w > 1e-3).map(([e, w]) => [e, +w.toFixed(3)]));
  if (Object.keys(m).length) k.m = m;
  const i = keyAt(time);
  if (i >= 0) clip.keys[i] = k; else clip.keys.push(k);
  clip.keys.sort((a, b) => a.t - b.t);
  renderTrack();
}

function refresh() {
  if (!rig || dragging) return;
  const pose = sample(clip, time, rig.names);
  applyPose(rig, pose);
  face = { ...pose.m };
  applyFace(rig, face);
  if (!playing) { renderSliders(); syncFace(); }
}

function setTime(t) {
  time = Math.max(0, Math.min(clip.duration, t));
  const r = $("#k-time");
  r.max = clip.duration;
  r.value = time;
  r.setAttribute("aria-valuetext", fmt(time));
  $("#k-time-val").textContent = fmt(time);
  $("#k-unkey").disabled = keyAt(time) < 0;
  refresh();
  renderTrack();
}
$("#k-time").addEventListener("input", (e) => setTime(+e.target.value));
$("#k-key").addEventListener("click", () => { keyHere(); status(`Clé posée à ${fmt(time)}.`); setTime(time); });
$("#k-unkey").addEventListener("click", () => {
  const i = keyAt(time);
  if (i >= 0) { clip.keys.splice(i, 1); status(`Clé de ${fmt(time)} supprimée.`); }
  setTime(time);
});
const jump = (dir) => {
  const ts = clip.keys.map((k) => k.t);
  const t = dir > 0 ? ts.find((x) => x > time + EPS) : [...ts].reverse().find((x) => x < time - EPS);
  if (t !== undefined) setTime(t);
};
$("#k-prev").addEventListener("click", () => jump(-1));
$("#k-next").addEventListener("click", () => jump(1));

function renderTrack() {
  const D = clip.duration || 1;
  $("#k-track").innerHTML = clip.keys.map((k) => `<span class="mk" style="left:${(k.t / D) * 100}%" data-t="${k.t}"></span>`).join("")
    + `<span class="head" style="left:${(time / D) * 100}%"></span>`;
  $("#k-unkey").disabled = keyAt(time) < 0;
}
$("#k-track").addEventListener("click", (e) => {
  if (e.target.dataset.t) { setTime(+e.target.dataset.t); return; }
  const r = $("#k-track").getBoundingClientRect();
  setTime(((e.clientX - r.left) / r.width) * clip.duration);
});

function play(on) {
  playing = on;
  $("#k-play").setAttribute("aria-pressed", String(on));
  $("#k-play").textContent = on ? "⏸ Pause" : "▶ Lire";
  if (on) { gizmo.detach(); if (time >= clip.duration - EPS) setTime(0); }
  else { select(selected); setTime(time); }
}
$("#k-play").addEventListener("click", () => play(!playing));

// copier la pose d'une animation existante
$("#k-src-t").addEventListener("input", (e) => e.target.setAttribute("aria-valuetext", `${Math.round(e.target.value * 100)} %`));
$("#k-src-copy").addEventListener("click", () => {
  const src = builtin.find((c) => c.name === $("#k-src").value);
  if (!src) return;
  restPose(rig);
  const mixer = new THREE.AnimationMixer(model);
  mixer.clipAction(src).play();
  mixer.setTime(+$("#k-src-t").value * src.duration);
  model.updateMatrixWorld(true);
  keyHere();
  mixer.stopAllAction();
  mixer.uncacheRoot(model);
  status(`Pose de « ${src.name} » copiée à ${fmt(time)}.`);
  setTime(time);
});

// ------------------------------------------------------------------ enregistrement
/** Réécrit le .glb : animations d'origine + animations faites à la main (à jour). */
async function writeModel(nextCustom) {
  const fresh = await loader.loadAsync(`${fileUrl(asset.model)}?t=${Date.now()}`);
  const root = fresh.scene;
  // retire du fichier les anciennes animations faites à la main, puis remet la liste à jour
  const old = new Set(Object.keys(asset.custom_clips || {}));
  root.animations = fresh.animations.filter((c) => !old.has(c.name));
  appendCustomClips(root, nextCustom);
  const glb = await toGLB(root);
  const res = await fetch(`/api/assets/${encodeURIComponent(asset.id)}/model`, { method: "POST", body: glb });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || res.statusText);
  const clips = Object.fromEntries(root.animations.map((c) => [c.name, +c.duration.toFixed(3)]));
  asset = await api(`/assets/${encodeURIComponent(asset.id)}`, { method: "PUT", body: { clips, custom_clips: nextCustom, model_source: { ...(asset.model_source || {}), rigged: true } } });
  custom = JSON.parse(JSON.stringify(nextCustom));
  builtin = root.animations;
}

$("#k-save").addEventListener("click", async (ev) => {
  const name = $("#k-name").value.trim();
  if (!name) { status("Donnez un nom à l'animation.", true); $("#k-name").focus(); return; }
  const reserved = builtin.map((c) => c.name).filter((n) => !(n in custom));
  if (reserved.includes(name)) { status(`« ${name} » est une animation d'origine du modèle : choisissez un autre nom.`, true); $("#k-name").focus(); return; }
  if (clip.keys.length < 1) { status("Posez au moins une clé (modifiez un os).", true); return; }
  ev.target.disabled = true;
  try {
    status("Enregistrement de l'animation…");
    const next = { ...custom };
    if (clipName !== NEW && clipName !== name) delete next[clipName];
    next[name] = { duration: clip.duration, loop: clip.loop !== false, keys: clip.keys };
    await writeModel(next);
    clipName = name;
    renderClipSelects();
    $("#k-clip").value = name;
    $("#k-delete").disabled = false;
    status(`Animation « ${name} » enregistrée : choisissez-la dans « Mouvement » d'un élément de scène ou pour des sprites.`);
  } catch (err) { status(err.message, true); }
  ev.target.disabled = false;
});

$("#k-delete").addEventListener("click", async () => {
  if (clipName === NEW || !confirm(`Supprimer l'animation « ${clipName} » ?`)) return;
  try {
    const next = { ...custom };
    delete next[clipName];
    await writeModel(next);
    renderClipSelects();
    openClip(Object.keys(custom)[0] || NEW);
    status("Animation supprimée.");
  } catch (err) { status(err.message, true); }
});

// ------------------------------------------------------------------ boucle et clavier
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = clock.getDelta();
  if (playing) {
    let t = time + dt;
    if (t > clip.duration) { if (clip.loop) t %= clip.duration; else { t = clip.duration; play(false); } }
    time = t;
    $("#k-time").value = t;
    $("#k-time-val").textContent = fmt(t);
    applyPose(rig, sample(clip, t, rig.names));
    const head = $("#k-track .head");
    if (head) head.style.left = `${(t / clip.duration) * 100}%`;
  }
  orbit.update();
  studio.render();
});

addEventListener("keydown", (e) => {
  if (e.target.closest("input, select, textarea, button, a")) return;
  if (e.key === " ") { e.preventDefault(); play(!playing); }
  else if (e.key === "k" || e.key === "K") { keyHere(); setTime(time); }
});

renderPostures();
loadPostures();
loadAssetList().catch((err) => status(err.message, true));
