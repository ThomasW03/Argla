// Éditeur du moteur Argla : bibliothèque d'assets, viewport interactif, réglages de rendu.

import { normalize, applyPreset, camera, LIGHT_PRESETS, GRADES } from "./engine/scene.js";
import { Renderer2D } from "./engine/render2d.js";
import * as TL from "./engine/timeline.js";
import * as PH from "./engine/physics.js";
import { drawDialogue, DIALOGUE_STYLES } from "./engine/dialogue.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fileUrl = (p) => (p ? `/files/${p}` : "");
const renderer = new Renderer2D(fileUrl);
renderer.onLoad = () => redraw();

const state = {
  scene: null, // scène normalisée en cours d'édition
  scenes: [],
  assets: {}, // id -> asset
  libType: "personnage",
  libSel: null,
  selected: null, // clé d'entité
  hits: [],
  helpers: { grid: true, horizon: true, thirds: false, safe: false },
  mode: "2d",
  time: 0, // instant de la timeline (secondes)
  playing: false,
};
let r3 = null; // rendu 3D, chargé à la demande (three.js vient du réseau)
window.argla = { state, get r3() { return r3; }, get matEditor() { return matEditor; } }; // pour le débogage dans la console
$("#stage").classList.add("mode-2d");

async function api(path, opts = {}) {
  const isBlob = opts.body instanceof Blob;
  const res = await fetch(`/api${path}`, {
    method: opts.method || "GET",
    headers: isBlob ? { "Content-Type": "image/png" } : { "Content-Type": "application/json" },
    body: opts.body === undefined ? undefined : isBlob ? opts.body : JSON.stringify(opts.body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || res.statusText);
  }
  return res.json();
}

function status(msg, error = false) {
  $("#status").textContent = msg;
  $("#status").className = `status ${error ? "error" : ""}`;
}

// =================================================================== rendu
let frame = 0;
/** Noms affichés des entités (pour les dialogues et la description de la scène). */
function entityNames() {
  return Object.fromEntries((state.scene?.entities || []).map((e) => [e.key, e.label || state.assets[e.asset]?.name || e.asset]));
}

function redraw() {
  if (!state.scene) return;
  const view = TL.viewAt(state.scene, state.time);
  const lines = TL.linesAt(state.scene, state.time);
  describeScene();
  if (state.mode === "3d") {
    if (r3) r3.setScene(view, state.assets).then(() => r3.setSelected(state.selected));
    const names = entityNames();
    const ov = $("#dlg-overlay");
    ov.classList.toggle("on", lines.length > 0);
    ov.innerHTML = lines.map((l) => `<div class="box">${l.who ? `<b>${esc(names[l.who] || "")}</b>` : ""}${esc(l.text)}</div>`).join("");
    return;
  }
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    const c = $("#canvas");
    state.hits = renderer.render(c, view, state.assets, { helpers: state.helpers, selected: state.selected });
    drawDialogue(c, lines, { style: state.scene.dialogueStyle || "vn", hits: state.hits, names: entityNames(), progress: typewriter(lines) });
  });
}

/** Effet machine à écrire pendant la lecture : part du texte affichée. */
function typewriter(lines) {
  if (!state.playing || !lines.length) return 1;
  const l = lines[0];
  return Math.min(1, (state.time - l.t) / Math.max(0.3, Math.min(l.d || 3, String(l.text).length / 30)));
}

/** Alternative textuelle de l'image de la scène (lecteurs d'écran). */
let lastDesc = "";
function describeScene() {
  const s = state.scene;
  const names = Object.values(entityNames());
  const decor = s.backdrop ? state.assets[s.backdrop]?.name : null;
  const d = `Scène « ${s.name} »${decor ? `, décor ${decor}` : ""} : ${names.length ? names.join(", ") : "aucun élément"}. Lumière ${s.light.preset}.`;
  if (d === lastDesc) return;
  lastDesc = d;
  $("#canvas").setAttribute("aria-label", d);
  r3?.canvas.setAttribute("aria-label", d);
}

// repères de composition (tiers, cadre sûr), au-dessus de la vue 2D ou 3D
const guides = document.createElement("div");
guides.id = "guides";
guides.setAttribute("aria-hidden", "true");
$("#stage").appendChild(guides);
function updateGuides(w, h) {
  guides.style.cssText = `position:absolute;left:50%;top:50%;width:${w}px;height:${h}px;transform:translate(-50%,-50%);pointer-events:none;`;
  const L = [];
  if (state.helpers.thirds) for (const f of [1 / 3, 2 / 3]) {
    L.push(`<div style="position:absolute;left:${f * 100}%;top:0;bottom:0;border-left:1px solid rgba(255,255,255,.45)"></div>`);
    L.push(`<div style="position:absolute;top:${f * 100}%;left:0;right:0;border-top:1px solid rgba(255,255,255,.45)"></div>`);
  }
  if (state.helpers.safe) L.push(`<div style="position:absolute;inset:5% 5%;border:1px dashed rgba(255,209,102,.8)"></div><div style="position:absolute;inset:10% 10%;border:1px dashed rgba(255,209,102,.45)"></div>`);
  guides.innerHTML = L.join("");
}

function fitCanvas() {
  if (!state.scene) return;
  const stage = $("#stage");
  const ratio = state.scene.width / state.scene.height;
  let w = stage.clientWidth, h = w / ratio;
  if (h > stage.clientHeight) { h = stage.clientHeight; w = h * ratio; }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const c = $("#canvas");
  c.style.width = `${w}px`;
  c.style.height = `${h}px`;
  c.width = Math.min(state.scene.width, Math.round(w * dpr));
  c.height = Math.round(c.width / ratio);
  updateGuides(w, h);
  if (r3) {
    if (r3.recording) r3.displaySize = { w: Math.round(w), h: Math.round(h), dpr }; // appliqué après l'export
    else r3.resize(Math.round(w), Math.round(h), dpr);
  }
  redraw();
}
new ResizeObserver(fitCanvas).observe($("#stage"));

async function reloadImages() {
  if (state.mode === "2d") await renderer.prepare(state.scene, state.assets);
  redraw();
}

// ============================================================ mode 2D / 3D
async function setMode(mode) {
  if (mode === "3d" && !r3) {
    status("Chargement du moteur 3D…");
    try {
      const { Renderer3D } = await import("./engine/render3d.js");
      r3 = new Renderer3D($("#stage"), fileUrl);
      r3.canvas.setAttribute("role", "img");
      lastDesc = "";
      attach3d(r3.canvas);
    } catch (e) {
      status(`Moteur 3D indisponible (three.js se charge depuis Internet) : ${e.message}`, true);
      return;
    }
    status("");
  }
  state.mode = mode;
  if (r3) r3.visible = mode === "3d";
  $("#stage").classList.toggle("mode-3d", mode === "3d");
  $("#stage").classList.toggle("mode-2d", mode === "2d");
  document.querySelectorAll("#mode button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
  document.querySelector(".opts3d").hidden = mode !== "3d";
  document.querySelectorAll(".opts2d").forEach((el) => (el.hidden = mode !== "2d"));
  fitCanvas();
}
document.querySelectorAll("#mode button").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
$("#free-cam").addEventListener("change", (e) => r3?.setFreeCamera(e.target.checked));
$("#reset-view").addEventListener("click", () => { $("#free-cam").checked = false; r3?.setFreeCamera(false); r3?.resetView(); });
$("#billboard").addEventListener("change", (e) => r3?.setBillboard(e.target.checked));

function attach3d(cv) {
  // capture sur le conteneur : si on attrape une entité, la caméra libre ne doit pas tourner
  $("#stage").addEventListener("pointerdown", (ev) => {
    if (state.mode !== "3d" || ev.target !== cv) return;
    const key = r3.pick(ev.clientX, ev.clientY);
    if (!key) {
      if (!r3.free) { state.selected = null; r3.setSelected(null); renderInspector(); renderTrack(); }
      return;
    }
    ev.stopPropagation();
    state.selected = key;
    r3.setSelected(key);
    renderInspector();
    renderTrack();
    const e = entity(key);
    const start = r3.groundPoint(ev.clientX, ev.clientY, e.lift || 0);
    const off = start ? { x: e.x - start.x, z: e.z - start.z } : { x: 0, z: 0 };
    ev.preventDefault();
    const move = (m) => {
      const g = r3.groundPoint(m.clientX, m.clientY, e.lift || 0);
      if (!g) return;
      e.x = +(g.x + off.x).toFixed(3);
      e.z = +Math.max(0.6, Math.min(300, g.z + off.z)).toFixed(3);
      changed();
    };
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); renderInspector(); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }, true);
  cv.addEventListener("wheel", (ev) => {
    const e = state.selected && entity(state.selected);
    if (!e || r3.free) return;
    ev.preventDefault();
    if (ev.shiftKey) e.lift = +Math.max(0, (e.lift || 0) + (ev.deltaY < 0 ? 0.05 : -0.05)).toFixed(2);
    else e.height = +Math.max(0.05, e.height * (ev.deltaY < 0 ? 1.04 : 1 / 1.04)).toFixed(3);
    changed({ inspector: true });
  }, { passive: false });
  cv.addEventListener("dragover", (ev) => ev.preventDefault());
  cv.addEventListener("drop", (ev) => {
    ev.preventDefault();
    const id = ev.dataTransfer.getData("text/argla-asset");
    if (id) addEntity(id, ev.dataTransfer.getData("text/argla-sprite") || null, r3.groundPoint(ev.clientX, ev.clientY) || { x: 0, z: 6 });
  });
}

// ================================================================ sauvegarde
let saveTimer = 0;
function changed({ images = false, inspector = false } = {}) {
  if (!state.playing && TL.autoKey(state.scene, state.time)) renderTrack();
  $("#save-state").textContent = "…";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 500);
  if (images) reloadImages();
  else redraw();
  if (inspector) renderInspector();
}

// ============================================================ annuler / rétablir
// Chaque enregistrement (regroupé toutes les 0,5 s) devient une étape d'historique.
const history = { undo: [], redo: [], committed: null };

function commitHistory() {
  const now = JSON.stringify(state.scene);
  if (history.committed !== null && now !== history.committed) {
    history.undo.push(history.committed);
    if (history.undo.length > 100) history.undo.shift();
    history.redo = [];
  }
  history.committed = now;
  updateHistoryButtons();
}

function updateHistoryButtons() {
  $("#undo").disabled = !history.undo.length;
  $("#redo").disabled = !history.redo.length;
}

async function travel(from, to) {
  clearTimeout(saveTimer);
  commitHistory(); // une modification en attente compte comme une étape
  if (!from.length) return;
  to.push(history.committed);
  history.committed = from.pop();
  const sel = state.selected;
  state.scene = normalize(JSON.parse(history.committed));
  state.selected = state.scene.entities.some((e) => e.key === sel) ? sel : null;
  TL.applyTime(state.scene, state.time);
  renderTrack();
  updateHistoryButtons();
  renderInspector();
  await reloadImages();
  await api(`/scenes/${encodeURIComponent(state.scene.id)}`, { method: "PUT", body: state.scene });
  $("#save-state").textContent = "enregistré";
}
const undo = () => travel(history.undo, history.redo);
const redo = () => travel(history.redo, history.undo);
$("#undo").addEventListener("click", undo);
$("#redo").addEventListener("click", redo);
window.addEventListener("keydown", (ev) => {
  if (!(ev.ctrlKey || ev.metaKey) || ev.target.closest("input, textarea, select")) return;
  const k = ev.key.toLowerCase();
  if (k === "z" && !ev.shiftKey) { ev.preventDefault(); undo(); }
  else if (k === "y" || (k === "z" && ev.shiftKey)) { ev.preventDefault(); redo(); }
});

async function save() {
  if (!state.scene) return;
  commitHistory();
  try {
    await api(`/scenes/${encodeURIComponent(state.scene.id)}`, { method: "PUT", body: state.scene });
    $("#save-state").textContent = "enregistré";
  } catch (e) {
    $("#save-state").textContent = "erreur d'enregistrement";
    status(e.message, true);
  }
}

// =================================================================== scènes
async function loadScenes(selectId) {
  state.scenes = await api("/scenes");
  if (!state.scenes.length) {
    const s = await api("/scenes", { method: "POST", body: { name: "Nouvelle scène" } });
    state.scenes = [s];
  }
  const id = selectId || state.scene?.id || state.scenes[0].id;
  $("#scene-select").innerHTML = state.scenes.map((s) => `<option value="${esc(s.id)}" ${s.id === id ? "selected" : ""}>${esc(s.name)}</option>`).join("");
  await openScene(id);
}

async function openScene(id) {
  await save();
  play(false);
  state.scene = normalize(await api(`/scenes/${encodeURIComponent(id)}`));
  state.selected = null;
  state.time = 0;
  TL.applyTime(state.scene, 0);
  history.undo = [];
  history.redo = [];
  history.committed = JSON.stringify(state.scene);
  updateHistoryButtons();
  $("#export-zip").href = `/api/scenes/${encodeURIComponent(id)}/export`;
  fitCanvas();
  renderInspector();
  renderTrack();
  await reloadImages();
}

$("#scene-select").addEventListener("change", (e) => openScene(e.target.value));
$("#scene-new").addEventListener("click", async () => {
  const name = prompt("Nom de la scène ?", "Nouvelle scène");
  if (!name) return;
  const s = await api("/scenes", { method: "POST", body: { name, backdrop: state.scene?.backdrop || null } });
  await loadScenes(s.id);
});

// =============================================================== bibliothèque
async function loadAssets() {
  const list = await api("/assets");
  state.assets = Object.fromEntries(list.map((a) => [a.id, a]));
  renderLibrary();
}

function thumbOf(a) {
  return a.type === "decor" ? a.images[0] : a.sprites[0]?.path;
}

function renderLibrary() {
  document.querySelectorAll("#lib-tabs button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.type === state.libType)));
  const items = Object.values(state.assets).filter((a) => a.type === state.libType);
  $("#lib-list").innerHTML = items.map((a) => `
    <li draggable="${a.type !== "decor" && a.sprites.length ? "true" : "false"}" data-id="${esc(a.id)}">
      <button class="asset ${a.type}" data-id="${esc(a.id)}" aria-pressed="${a.id === state.libSel}">
        <span class="thumb">${thumbOf(a) ? `<img src="${fileUrl(thumbOf(a))}" alt="">` : "?"}</span>
        <span class="name">${esc(a.name)}</span></button></li>`).join("") || '<li class="muted" style="grid-column:1/-1">Aucun asset de ce type.</li>';
  document.querySelectorAll("#lib-list li[data-id]").forEach((el) => {
    el.querySelector("button").addEventListener("click", () => {
      state.libSel = el.dataset.id;
      renderLibrary();
      $(`#lib-list button[data-id="${CSS.escape(el.dataset.id)}"]`)?.focus();
    });
    el.addEventListener("dragstart", (e) => e.dataTransfer.setData("text/argla-asset", el.dataset.id));
  });
  renderAssetPanel();
}

function renderAssetPanel() {
  const a = state.assets[state.libSel];
  const panel = $("#asset-panel");
  if (!a || a.type !== state.libType) { panel.innerHTML = ""; return; }
  const isDecor = a.type === "decor";
  panel.innerHTML = `<div class="card">
    <h3 class="asset-title">${esc(a.name)}</h3>
    <label for="a-desc">Description visuelle</label>
    <textarea id="a-desc" rows="3">${esc(a.description)}</textarea>
    ${isDecor
      ? `${a.images[0] ? `<img class="backdrop-preview" src="${fileUrl(a.images[0])}" alt="Décor ${esc(a.name)}">` : ""}
         <label for="a-extra">Précision pour le générateur (lumière, saison…)</label>
         <input id="a-extra">
         <button id="a-gen">${a.images.length ? "Nouveau décor" : "Générer le décor"}</button>
         ${a.images.length ? `<button id="a-use" class="primary">Utiliser comme décor</button>
           <h3>Profondeur</h3>
           ${a.depth && a.depth.image === a.images[0] ? `<img class="backdrop-preview" src="${fileUrl(a.depth.path)}?v=${encodeURIComponent(a.depth.path)}" alt="Carte de profondeur du décor : clair = proche">` : `<span class="muted">Pas encore calculée : le décor reste une image plate en 3D.</span>`}
           <button id="a-depth">${a.depth && a.depth.image === a.images[0] ? "Recalculer la profondeur" : "Calculer la profondeur"}</button>
           <span class="muted">IA exécutée dans le navigateur (modèle Depth Anything, téléchargé une fois depuis Hugging Face).</span>` : ""}`
      : `${a.sprites.length ? `<ul class="sprites" aria-label="Sprites (cliquer pour ajouter ce sprite à la scène)">${a.sprites.map((s) => `<li><button class="sprite-btn" draggable="true" data-sprite="${esc(s.path)}" aria-label="Ajouter à la scène : ${esc([s.expression, s.pose, s.style].filter(Boolean).join(", "))}"><img src="${fileUrl(s.path)}" alt=""><span class="cap">${esc(s.expression)}</span></button></li>`).join("")}</ul>` : '<span class="muted">Pas encore de sprite.</span>'}
         ${a.type === "personnage" ? `<div class="row"><input id="a-expr" placeholder="Expression" aria-label="Expression du sprite à générer"><input id="a-pose" placeholder="Pose" aria-label="Pose du sprite à générer"></div>` : ""}
         <div class="row"><button id="a-gen" style="flex:1">Générer un sprite</button><label class="btn" title="Importer une image et la détourer">Importer une image…<input id="a-import" type="file" accept="image/png,image/jpeg,image/webp" hidden></label></div>
         <label class="btn" style="text-align:center" title="Grille d'images : une ligne par direction, une colonne par image (RPG Maker, LPC…)">Importer une planche de sprites…<input id="a-sheet" type="file" accept="image/png,image/webp,image/gif" hidden></label>
         ${a.sprites.length ? `<button id="a-add" class="primary">Ajouter à la scène</button>` : ""}
         <h3>Modèle 3D</h3>
         <div class="muted">${modelSummary(a)}</div>
         ${a.sprites.length ? `<div class="row"><button id="a-model-gen" style="flex:1">${a.model ? "Regénérer le modèle 3D" : "Générer le modèle 3D"}</button>
           ${a.type === "personnage" ? `<label class="muted" title="Squelette + animations de marche et de course"><input type="checkbox" id="a-rig" checked> squelette</label>` : ""}</div>` : ""}
         <div id="a-job" class="status"></div>
         ${a.generator ? `<button id="a-gen-edit" class="primary">Modifier (générateur à pièces)</button>` : ""}
         ${a.procedural ? `<a class="btn" href="/creer?asset=${encodeURIComponent(a.id)}">Modifier dans l'atelier de création 3D</a>` : ""}
         ${a.model && (a.model_source?.rigged || Object.keys(a.clips || {}).length) ? `<a class="btn" href="/poses?asset=${encodeURIComponent(a.id)}">Poses et animations…</a>` : ""}
         ${a.procedural ? `<button id="a-rebuild" title="Reconstruit le modèle avec la version actuelle du générateur (squelette, animations)">Reconstruire le modèle procédural</button>` : ""}
         ${a.model ? `<button id="a-materials" class="primary">Matériaux et textures…</button>
           <button id="a-bake">Sprites depuis la 3D…</button>` : ""}
         <div class="row"><label class="btn" style="flex:1;text-align:center">Importer un .glb<input id="a-model" type="file" accept=".glb" hidden></label>${a.model ? `<button id="a-model-del" aria-label="Supprimer le modèle 3D (retour au sprite en 3D)" title="Supprimer le modèle 3D">✕</button>` : ""}</div>
         <label class="field"><span>Taille réelle</span><input id="a-height" type="range" min="0.05" max="4" step="0.01" value="${a.height}"><span class="val">${a.height} m</span></label>`}
    <div class="row"><button id="a-save" style="flex:1">Enregistrer</button><button id="a-del" class="danger">Supprimer</button></div>
    <div id="a-status" class="status" role="status"></div></div>`;

  const st = (m, err) => { $("#a-status").textContent = m; $("#a-status").className = `status ${err ? "error" : ""}`; };
  panel.querySelectorAll("[data-sprite]").forEach((f) => {
    f.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/argla-asset", a.id); e.dataTransfer.setData("text/argla-sprite", f.dataset.sprite); });
    f.addEventListener("click", () => addEntity(a.id, f.dataset.sprite, null));
  });
  $("#a-height")?.addEventListener("input", (e) => (e.target.nextElementSibling.textContent = `${e.target.value} m`));
  $("#a-save").addEventListener("click", async () => {
    const values = { description: $("#a-desc").value };
    if ($("#a-height")) values.height = +$("#a-height").value;
    state.assets[a.id] = await api(`/assets/${encodeURIComponent(a.id)}`, { method: "PUT", body: values });
    st("Enregistré.");
  });
  $("#a-del").addEventListener("click", async () => {
    if (!confirm(`Supprimer l'asset « ${a.name} » ? Ses images restent sur le disque.`)) return;
    await api(`/assets/${encodeURIComponent(a.id)}`, { method: "DELETE" });
    state.libSel = null;
    await loadAssets();
  });
  $("#a-gen").addEventListener("click", async (e) => {
    e.target.disabled = true;
    st("Génération en cours…");
    try {
      await api(`/assets/${encodeURIComponent(a.id)}`, { method: "PUT", body: { description: $("#a-desc").value } });
      const r = isDecor
        ? await api(`/assets/${encodeURIComponent(a.id)}/backdrop`, { method: "POST", body: { extra: $("#a-extra").value } })
        : await api(`/assets/${encodeURIComponent(a.id)}/sprites`, { method: "POST", body: { expression: $("#a-expr")?.value || "", pose: $("#a-pose")?.value || "" } });
      state.assets[a.id] = r.asset;
      renderLibrary();
      if (isDecor && state.scene.backdrop === a.id) reloadImages();
    } catch (err) {
      st(err.message, true);
      e.target.disabled = false;
    }
  });
  $("#a-depth")?.addEventListener("click", async (ev) => {
    ev.target.disabled = true;
    try {
      const { estimateDepth } = await import("./engine/depthEstimate.js");
      const png = await estimateDepth(fileUrl(a.images[0]), (m) => st(m));
      const res = await fetch(`/api/assets/${encodeURIComponent(a.id)}/depth`, { method: "POST", body: png });
      if (!res.ok) throw new Error((await res.json()).detail);
      state.assets[a.id] = await res.json();
      renderLibrary();
      await reloadImages();
      status("Profondeur du décor calculée : le décor a du relief en 3D et cache les personnages placés derrière.");
    } catch (err) {
      st(`Profondeur impossible : ${err.message}`, true);
      ev.target.disabled = false;
    }
  });
  $("#a-use")?.addEventListener("click", () => {
    state.scene.backdrop = a.id;
    if (a.horizon) state.scene.camera.horizon = a.horizon;
    changed({ images: true, inspector: true });
  });
  $("#a-add")?.addEventListener("click", () => addEntity(a.id, null, null));
  $("#a-materials")?.addEventListener("click", () => openMaterials(a.id));
  $("#a-bake")?.addEventListener("click", () => openBake(a.id));
  $("#a-rebuild")?.addEventListener("click", async (ev) => {
    if (a.paint && !confirm("La peinture de ce modèle ne correspondra plus au nouveau modèle et sera retirée. Continuer ?")) return;
    ev.target.disabled = true;
    st("Reconstruction…");
    try {
      const { KINDS, toGLB } = await import("./engine/procedural/index.js");
      await KINDS[a.procedural.kind].prepare?.(a.procedural.options);
      const obj = KINDS[a.procedural.kind].build(a.procedural.options);
      const res = await fetch(`/api/assets/${encodeURIComponent(a.id)}/model`, { method: "POST", body: await toGLB(obj) });
      if (!res.ok) throw new Error((await res.json()).detail);
      if (a.paint) await api(`/assets/${encodeURIComponent(a.id)}/paint`, { method: "DELETE" });
      const clips = Object.fromEntries((obj.animations || []).map((c) => [c.name, +c.duration.toFixed(3)]));
      state.assets[a.id] = await api(`/assets/${encodeURIComponent(a.id)}`, { method: "PUT", body: { clips, model_source: { provider: "procédural", kind: a.procedural.kind, rigged: Object.keys(clips).length > 0 } } });
      renderLibrary();
      redraw();
      status(`Modèle de « ${a.name} » reconstruit${Object.keys(clips).length ? ` : animations ${Object.keys(clips).join(", ")}` : ""}.`);
    } catch (err) { st(err.message, true); ev.target.disabled = false; }
  });
  $("#a-gen-edit")?.addEventListener("click", () => openGenerator(a.id));
  $("#a-sheet")?.addEventListener("change", (ev) => {
    const file = ev.target.files[0];
    ev.target.value = "";
    if (file) openSheet(a.id, file);
  });
  $("#a-import")?.addEventListener("change", async (ev) => {
    const file = ev.target.files[0];
    ev.target.value = "";
    if (!file) return;
    try {
      const { SpriteEditor } = await import("./engine/spriteEditor.js");
      spriteEditor ||= new SpriteEditor($("#sprite-editor"));
      const r = await spriteEditor.open(file, a.name);
      if (!r) return;
      st("Enregistrement du sprite…");
      const q = new URLSearchParams({ keep: "true", expression: r.expression, pose: r.pose });
      const res = await fetch(`/api/assets/${encodeURIComponent(a.id)}/sprites/upload?${q}`, { method: "POST", body: r.blob });
      if (!res.ok) throw new Error((await res.json()).detail);
      state.assets[a.id] = (await res.json()).asset;
      renderLibrary();
      status(`Sprite importé pour « ${a.name} ».`);
    } catch (err) {
      st(err.message, true);
    }
  });
  $("#a-model-gen")?.addEventListener("click", async (ev) => {
    ev.target.disabled = true;
    try {
      await api(`/assets/${encodeURIComponent(a.id)}/model/generate`, { method: "POST", body: { rig: $("#a-rig")?.checked ?? false } });
      watchJob(a.id);
    } catch (err) {
      st(err.message, true);
      ev.target.disabled = false;
    }
  });
  watchJob(a.id, true);
  $("#a-model")?.addEventListener("change", async (ev) => {
    const f = ev.target.files[0];
    if (!f) return;
    st("Import du modèle…");
    try {
      const res = await fetch(`/api/assets/${encodeURIComponent(a.id)}/model`, { method: "POST", body: f });
      if (!res.ok) throw new Error((await res.json()).detail);
      state.assets[a.id] = await res.json();
      renderLibrary();
      redraw();
    } catch (err) { st(err.message, true); }
  });
  $("#a-model-del")?.addEventListener("click", async () => {
    state.assets[a.id] = await api(`/assets/${encodeURIComponent(a.id)}/model`, { method: "DELETE" });
    renderLibrary();
    redraw();
  });
}

function modelSummary(a) {
  if (!a.model) return "Aucun : en 3D, l'asset est une carte (son sprite).";
  const src = a.model_source || {};
  const how = { meshy: "généré par Meshy", placeholder: "découpe papier", "procédural": "procédural (moteur)" }[src.provider] || "importé";
  const anims = Object.keys(a.animations || {});
  const all = [...new Set([...anims, ...Object.keys(a.clips || {})])];
  return `Modèle ${how}${src.rigged ? ", avec squelette" : ""}${all.length ? ` · animations : ${all.join(", ")}` : ""}.`;
}

// suivi d'une génération 3D en cours (interrogation du serveur toutes les 2,5 s)
const watching = new Set();
async function watchJob(assetId, quiet = false) {
  if (watching.has(assetId)) return;
  watching.add(assetId);
  try {
    for (;;) {
      const j = await api(`/jobs/${encodeURIComponent(assetId)}`);
      const box = state.libSel === assetId ? $("#a-job") : null;
      if (j.status === "idle") return;
      if (j.status === "running") {
        if (box) box.textContent = `${j.step}… ${j.progress} %`;
        const btn = state.libSel === assetId && $("#a-model-gen");
        if (btn) btn.disabled = true;
        await new Promise((r) => setTimeout(r, 2500));
        continue;
      }
      if (j.status === "error" && box && !quiet) { box.textContent = j.error; box.className = "status error"; }
      if (j.status === "error" && box && quiet) { box.textContent = `Dernière génération échouée : ${j.error}`; box.className = "status error"; }
      if (j.status === "done" && !quiet) {
        state.assets[assetId] = await api(`/assets/${encodeURIComponent(assetId)}`);
        renderLibrary();
        redraw();
        status(`Modèle 3D de « ${state.assets[assetId].name} » prêt.`);
      }
      return;
    }
  } finally {
    watching.delete(assetId);
  }
}

document.querySelectorAll("#lib-tabs button").forEach((b) =>
  b.addEventListener("click", () => { state.libType = b.dataset.type; state.libSel = null; renderLibrary(); })
);
$("#new-create").addEventListener("click", async () => {
  const name = $("#new-name").value.trim();
  if (!name) return;
  const a = await api("/assets", { method: "POST", body: { type: state.libType, name, description: $("#new-desc").value } });
  $("#new-name").value = $("#new-desc").value = "";
  $("#lib-new").open = false;
  state.libSel = a.id;
  await loadAssets();
});

// ===================================================== sprites depuis la 3D
const bake = { assetId: null, model: null, views: [], lib: null };
async function openBake(assetId) {
  bake.lib ||= await import("./engine/spriteBake.js");
  const a = state.assets[assetId];
  bake.assetId = assetId;
  bake.views = [];
  $("#bk-name").textContent = a.name;
  $("#bk-angles").innerHTML = Object.entries(bake.lib.ANGLE_SETS).map(([k, v]) => `<option value="${k}" ${k === "huit" ? "selected" : ""}>${esc(v.label)}</option>`).join("");
  $("#bk-thumbs").innerHTML = "";
  $("#bk-save").disabled = true;
  bakeStyleFields();
  $("#bk-status").textContent = "Chargement du modèle…";
  $("#bake-dlg").showModal();
  try {
    bake.model = await bake.lib.loadAssetModel(a, fileUrl);
    const anims = Object.keys(bake.model.clips);
    $("#bk-anim").innerHTML = `<option value="">Aucune (pose de base)</option>` + anims.map((n) => `<option>${esc(n)}</option>`).join("");
    const exprs = bake.model.exprs || {};
    $("#bk-expr").innerHTML = `<option value="">Neutre</option>` + Object.entries(exprs).map(([k, l]) => `<option value="${esc(k)}">${esc(l)}</option>`).join("");
    $("#bk-expr-wrap").hidden = !Object.keys(exprs).length;
    $("#bk-status").textContent = anims.length ? "" : "Ce modèle n'a pas d'animation : seules les vues de la pose de base sont possibles.";
  } catch (err) {
    $("#bk-status").textContent = `Modèle illisible : ${err.message}`;
  }
}

function bakeStyleFields() {
  const s = $("#bk-style").value;
  document.querySelectorAll(".bk-anime").forEach((el) => (el.hidden = s !== "anime"));
  document.querySelectorAll(".bk-pixel").forEach((el) => (el.hidden = s !== "pixel"));
  document.querySelectorAll(".bk-real").forEach((el) => (el.hidden = s !== "realiste"));
}
$("#bk-style").addEventListener("change", bakeStyleFields);

$("#bk-preview").addEventListener("click", async (ev) => {
  if (!bake.model) return;
  ev.target.disabled = true;
  $("#bk-status").textContent = "Rendu des vues…";
  try {
    for (const v of bake.views) URL.revokeObjectURL(v.url);
    bake.views = await bake.lib.bakeSprites(bake.model, {
      angles: bake.lib.ANGLE_SETS[$("#bk-angles").value].angles,
      elevation: +$("#bk-elev").value,
      height: +$("#bk-size").value,
      anim: $("#bk-anim").value || null,
      expression: $("#bk-expr").value || null,
      frames: Math.max(1, Math.min(16, +$("#bk-frames").value || 1)),
      style: $("#bk-style").value,
      tones: +$("#bk-tones").value,
      line: Math.max(0, Math.min(8, +$("#bk-line").value || 0)),
      innerLines: $("#bk-inner").checked,
      pixelHeight: +$("#bk-ph").value,
      colors: +$("#bk-colors").value,
      pixelOutline: $("#bk-pout").value,
    });
    if ($("#bk-style").value === "realiste" && $("#bk-ai").checked) await realifyViews();
    $("#bk-thumbs").innerHTML = bake.views.map((v) => `<figure><img src="${v.url}" alt="" class="${v.style === "pixel" ? "px" : ""}"><figcaption>${esc(v.label)}</figcaption></figure>`).join("");
    $("#bk-status").textContent = `${bake.views.length} vue(s) prête(s).`;
    $("#bk-save").disabled = !bake.views.length;
  } catch (err) {
    $("#bk-status").textContent = err.message;
  } finally {
    ev.target.disabled = false;
  }
});

/** Finition IA de chaque vue, dans l'ordre ; la première sert de référence aux suivantes. */
async function realifyViews() {
  const settings = await api("/settings");
  if (bake.views.length > 4 && settings.image_provider !== "placeholder"
      && !confirm(`${bake.views.length} vues = ${bake.views.length} générations payantes chez le générateur d'images. Continuer ?`)) return;
  let anchor = null;
  for (let i = 0; i < bake.views.length; i++) {
    const v = bake.views[i];
    $("#bk-status").textContent = `Finition réaliste ${i + 1}/${bake.views.length}${settings.image_provider === "placeholder" ? " (aperçu sans IA : choisissez un générateur dans ⚙)" : ""}…`;
    const q = new URLSearchParams({ extra: $("#bk-ai-extra").value });
    if (anchor) q.set("anchor", anchor);
    const res = await fetch(`/api/assets/${encodeURIComponent(bake.assetId)}/realistic?${q}`, { method: "POST", body: v.blob });
    if (!res.ok) throw new Error((await res.json()).detail);
    anchor ||= res.headers.get("X-Anchor");
    URL.revokeObjectURL(v.url);
    v.blob = await res.blob();
    v.url = URL.createObjectURL(v.blob);
    v.label = v.label.replace("réaliste", "réaliste IA");
  }
}

$("#bk-save").addEventListener("click", async (ev) => {
  const id = bake.assetId;
  ev.target.disabled = true;
  try {
    if ($("#bk-replace").checked) {
      const a = state.assets[id];
      const style = $("#bk-style").value;
      const keep = a.sprites.filter((s) => !(s.source === "vues 3D" && (s.style || "3d") === style));
      if (keep.length !== a.sprites.length) state.assets[id] = await api(`/assets/${encodeURIComponent(id)}`, { method: "PUT", body: { sprites: keep } });
    }
    let n = 0;
    for (const v of bake.views) {
      $("#bk-status").textContent = `Envoi ${++n}/${bake.views.length}…`;
      const q = new URLSearchParams({ keep: "true", source: "vues 3D", angle: v.angle, pose: v.label, expression: $("#bk-expr").selectedOptions[0]?.value ? $("#bk-expr").selectedOptions[0].textContent.toLowerCase() : "neutre", style: v.style });
      if (v.anim) { q.set("anim", v.anim); q.set("frame", v.frame); q.set("frames", v.frames); q.set("duration", bake.model.clips[v.anim].duration); }
      const res = await fetch(`/api/assets/${encodeURIComponent(id)}/sprites/upload?${q}`, { method: "POST", body: v.blob });
      if (!res.ok) throw new Error((await res.json()).detail);
      state.assets[id] = (await res.json()).asset;
    }
    // les entités de cet asset passent en angle automatique
    for (const e of state.scene.entities) if (e.asset === id) { e.autoAngle = true; e.viewStyle = bake.views[0]?.style || "3d"; }
    renderLibrary();
    changed({ images: true, inspector: true });
    $("#bk-status").textContent = `${bake.views.length} sprites ajoutés. En 2D, la « Rotation » de l'entité choisit l'angle.`;
  } catch (err) {
    $("#bk-status").textContent = err.message;
    ev.target.disabled = false;
  }
});

// ===================================================== générateur à pièces
const gen = { lib: null, options: null, assetId: null, timer: 0 };

async function openGenerator(assetId = null) {
  gen.lib ||= await import("./engine/charGen.js");
  sheet.lib ||= await import("./engine/sheetImport.js");
  gen.assetId = assetId;
  const a = assetId && state.assets[assetId];
  gen.options = { ...gen.lib.DEFAULTS, ...(a?.generator || {}) };
  $("#gen-name").value = a ? a.name : "Aventurier";
  $("#gen-name").disabled = !!a;
  $("#gen-save").textContent = a ? "Mettre à jour le personnage" : "Créer le personnage";
  $("#gen-status").textContent = "";
  $("#gen-parts").innerHTML = Object.entries(gen.lib.CATALOG).map(([k, c]) =>
    `<label>${esc(c.label)} <select data-g="${k}">${Object.entries(c.options).map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join("")}</select></label>`).join("");
  $("#gen-colors").innerHTML = Object.entries(gen.lib.COLORS).map(([k, c]) =>
    `<div class="gen-color"><label for="g-${k}">${esc(c.label)}</label><input type="color" id="g-${k}" data-g="${k}"><span class="swatches">${c.swatches.map((s) => `<button type="button" data-sw="${k}" data-c="${s}" style="background:${s}" aria-label="${esc(c.label)} : ${s}"></button>`).join("")}</span></div>`).join("");
  document.querySelectorAll("#gen-dlg [data-g]").forEach((el) => el.addEventListener("input", () => { gen.options[el.dataset.g] = el.value; genPreview(); }));
  document.querySelectorAll("#gen-dlg [data-sw]").forEach((s) => s.addEventListener("click", () => { gen.options[s.dataset.sw] = s.dataset.c; genFill(); genPreview(); }));
  genFill();
  genPreview();
  $("#gen-dlg").showModal();
}

function genFill() {
  document.querySelectorAll("#gen-dlg [data-g]").forEach((el) => (el.value = gen.options[el.dataset.g]));
}

function genPreview() {
  const box = $("#gen-preview");
  if (!box.children.length) box.innerHTML = ["face", "gauche", "droite", "dos"].map((d) => `<canvas data-dir="${d}" width="32" height="48"></canvas>`).join("");
  // planche (pour le téléchargement) + aperçu animé : marche 1-2-1-0
  const sheetCanvas = gen.lib.renderSheet(gen.options);
  $("#gen-download").href = sheetCanvas.toDataURL("image/png");
  $("#gen-download").download = `${($("#gen-name").value || "personnage").replace(/[^\w-]+/g, "_")}.png`;
  const cells = {};
  for (const d of ["face", "gauche", "droite", "dos"]) cells[d] = [0, 1, 2].map((f) => gen.lib.renderCell(gen.options, d, f));
  clearInterval(gen.timer);
  let i = 0;
  const order = [1, 2, 1, 0];
  const tick = () => {
    box.querySelectorAll("canvas").forEach((c) => { const g = c.getContext("2d"); g.clearRect(0, 0, 32, 48); g.drawImage(cells[c.dataset.dir][order[i % 4]], 0, 0); });
    i++;
  };
  tick();
  gen.timer = setInterval(() => { if (!$("#gen-dlg").open) return clearInterval(gen.timer); tick(); }, 170);
}

$("#gen-open").addEventListener("click", () => openGenerator());
$("#gen-random").addEventListener("click", () => { gen.options = { ...gen.options, ...gen.lib.randomOptions() }; genFill(); genPreview(); });

$("#gen-save").addEventListener("click", async (ev) => {
  ev.target.disabled = true;
  try {
    let id = gen.assetId;
    if (!id) {
      const a = await api("/assets", { method: "POST", body: { type: "personnage", name: $("#gen-name").value.trim() || "Aventurier", description: "Personnage à pièces (générateur pixel d'Argla)" } });
      id = a.id;
    }
    // la planche générée passe par le même découpage que l'import de planches RPG Maker
    const sheetCanvas = gen.lib.renderSheet(gen.options);
    const g = sheetCanvas.getContext("2d", { willReadFrequently: true });
    const pixels = g.getImageData(0, 0, sheetCanvas.width, sheetCanvas.height);
    const p = sheet.lib.PRESETS.rpgm1;
    const parts = sheet.lib.sliceSheet(pixels, { ...p, block: 0, key: null, dirs: [...p.dirs], anim: "Marche", scale: 8 });
    const a0 = state.assets[id] || await api(`/assets/${encodeURIComponent(id)}`);
    const keep = (a0.sprites || []).filter((s) => s.source !== "générateur");
    await api(`/assets/${encodeURIComponent(id)}`, { method: "PUT", body: { sprites: keep, generator: gen.options, height: 1.6 } });
    let n = 0;
    for (const part of parts) {
      $("#gen-status").textContent = `Enregistrement ${++n}/${parts.length}…`;
      const q = new URLSearchParams({ keep: "true", crop: "false", source: "générateur", angle: part.angle, style: "pixel", pose: part.label, expression: "neutre" });
      if (part.anim) { q.set("anim", part.anim); q.set("frame", part.frame); q.set("frames", part.frames); q.set("duration", part.duration); }
      const blob = await new Promise((r) => part.canvas.toBlob(r, "image/png"));
      const res = await fetch(`/api/assets/${encodeURIComponent(id)}/sprites/upload?${q}`, { method: "POST", body: blob });
      if (!res.ok) throw new Error((await res.json()).detail);
    }
    for (const e of state.scene.entities) if (e.asset === id) { e.autoAngle = true; e.viewStyle = "pixel"; }
    state.libType = "personnage";
    state.libSel = id;
    await loadAssets();
    changed({ images: true, inspector: true });
    $("#gen-status").textContent = `« ${state.assets[id].name} » prêt : ${parts.length} sprites (4 directions, repos + marche).`;
    gen.assetId = id;
    $("#gen-save").textContent = "Mettre à jour le personnage";
    $("#gen-name").disabled = true;
  } catch (err) {
    $("#gen-status").textContent = err.message;
  } finally {
    ev.target.disabled = false;
  }
});

// ===================================================== planches de sprites
const sheet = { lib: null, assetId: null, pixels: null, img: null, parts: [] };

async function openSheet(assetId, file) {
  sheet.lib ||= await import("./engine/sheetImport.js");
  sheet.assetId = assetId;
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error("Image illisible."));
    i.src = URL.createObjectURL(file);
  });
  const c = document.createElement("canvas");
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  sheet.img = c;
  sheet.pixels = g.getImageData(0, 0, c.width, c.height);
  sheet.parts = [];
  $("#sh-name").textContent = state.assets[assetId].name;
  $("#sh-preset").innerHTML = Object.entries(sheet.lib.PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.label)}</option>`).join("");
  // devinette : 8 personnages RPG Maker si l'image est 4 fois plus large que haute… sinon un personnage
  const ratio = c.width / c.height;
  $("#sh-preset").value = Math.abs(ratio - 1.5) < 0.05 && c.width >= 400 ? "rpgm8" : Math.abs(ratio - 0.75) < 0.05 ? "rpgm1" : Math.abs(ratio - 2.25) < 0.05 ? "lpc" : "libre";
  applySheetPreset();
  $("#sh-thumbs").innerHTML = "";
  $("#sh-import").disabled = true;
  $("#sh-status").textContent = `${c.width} × ${c.height} px`;
  $("#sheet-dlg").showModal();
}

function applySheetPreset() {
  const p = sheet.lib.PRESETS[$("#sh-preset").value];
  $("#sh-cols").value = p.cols; $("#sh-rows").value = p.rows; $("#sh-bx").value = p.blocksX; $("#sh-by").value = p.blocksY;
  $("#sh-order").value = p.order; $("#sh-rest").value = p.rest; $("#sh-fps").value = p.fps; $("#sh-style").value = p.style;
  $("#sh-scale").value = p.style === "pixel" ? Math.max(1, Math.round(320 / (sheet.pixels.height / p.rows))) : 1;
  sheet.dirs = [...p.dirs];
  renderSheetForm();
}

function sheetOptions() {
  const cols = Math.max(1, +$("#sh-cols").value || 1), rows = Math.max(1, +$("#sh-rows").value || 1);
  const blocksX = Math.max(1, +$("#sh-bx").value || 1), blocksY = Math.max(1, +$("#sh-by").value || 1);
  let key = null;
  if ($("#sh-key").value === "corner") { const d = sheet.pixels.data; key = [d[0], d[1], d[2]]; }
  return {
    cols, rows, blocksX, blocksY, block: Math.min(+$("#sh-block").value || 0, blocksX * blocksY - 1), key,
    dirs: sheet.dirs, order: $("#sh-order").value, rest: +$("#sh-rest").value, fps: +$("#sh-fps").value || 6,
    anim: $("#sh-anim").value.trim() || null, style: $("#sh-style").value, scale: Math.max(1, Math.min(12, +$("#sh-scale").value || 1)),
  };
}

function renderSheetForm() {
  const o = sheetOptions();
  const nBlocks = o.blocksX * o.blocksY;
  const cur = Math.min(+$("#sh-block").value || 0, nBlocks - 1);
  $("#sh-block").innerHTML = Array.from({ length: nBlocks }, (_, i) => `<option value="${i}" ${i === cur ? "selected" : ""}>${i + 1}</option>`).join("");
  const perRow = o.rows / o.blocksY;
  sheet.dirs = Array.from({ length: perRow }, (_, r) => (sheet.dirs[r] === undefined ? "" : sheet.dirs[r]));
  const opts = (sel) => `<option value="" ${sel === "" ? "selected" : ""}>(ignorer)</option>` + Object.entries(sheet.lib.DIRS).map(([a, n]) => `<option value="${a}" ${String(sel) === a ? "selected" : ""}>${esc(n)}</option>`).join("");
  $("#sh-rowsmap").innerHTML = sheet.dirs.map((d, r) => `<span>Ligne ${r + 1}</span><select data-row="${r}">${opts(d)}</select>`).join("");
  $("#sh-rowsmap").querySelectorAll("select").forEach((s) => s.addEventListener("change", () => { sheet.dirs[+s.dataset.row] = s.value === "" ? "" : +s.value; drawSheetGrid(); }));
  drawSheetGrid();
}

function drawSheetGrid() {
  const o = sheetOptions();
  const cv = $("#sh-canvas");
  cv.width = sheet.img.width; cv.height = sheet.img.height;
  const g = cv.getContext("2d");
  g.drawImage(sheet.img, 0, 0);
  const lw = Math.max(1, cv.width / 400);
  g.lineWidth = lw;
  const cw = cv.width / o.cols, ch = cv.height / o.rows;
  g.strokeStyle = "rgba(255,255,255,0.35)";
  for (let c = 0; c <= o.cols; c++) { g.beginPath(); g.moveTo(c * cw, 0); g.lineTo(c * cw, cv.height); g.stroke(); }
  for (let r = 0; r <= o.rows; r++) { g.beginPath(); g.moveTo(0, r * ch); g.lineTo(cv.width, r * ch); g.stroke(); }
  // bloc choisi en surbrillance
  const cells = sheet.lib.gridCells(cv.width, cv.height, o);
  const first = cells[0][0], last = cells.at(-1).at(-1);
  g.strokeStyle = "#a78bfa";
  g.lineWidth = lw * 3;
  g.strokeRect(first.x, first.y, last.x + last.w - first.x, last.y + last.h - first.y);
}

for (const id of ["#sh-cols", "#sh-rows", "#sh-bx", "#sh-by", "#sh-block"]) $(id).addEventListener("change", renderSheetForm);
$("#sh-preset").addEventListener("change", applySheetPreset);

$("#sh-preview-btn").addEventListener("click", () => {
  const o = sheetOptions();
  if ((o.cols % o.blocksX) || (o.rows % o.blocksY)) { $("#sh-status").textContent = "Les colonnes et les lignes doivent se diviser exactement en blocs."; return; }
  sheet.parts = sheet.lib.sliceSheet(sheet.pixels, o);
  $("#sh-thumbs").innerHTML = sheet.parts.map((p) => `<figure><img src="${p.canvas.toDataURL()}" alt=""><figcaption>${esc(p.label)}</figcaption></figure>`).join("");
  $("#sh-status").textContent = sheet.parts.length ? `${sheet.parts.length} sprite(s) prêts.` : "Rien de visible dans ce bloc (vérifiez le fond et la grille).";
  $("#sh-import").disabled = !sheet.parts.length;
});

$("#sh-import").addEventListener("click", async (ev) => {
  const id = sheet.assetId, style = $("#sh-style").value;
  ev.target.disabled = true;
  try {
    if ($("#sh-replace").checked) {
      const a = state.assets[id];
      const keep = a.sprites.filter((s) => !(s.source === "planche" && (s.style || "3d") === style));
      if (keep.length !== a.sprites.length) state.assets[id] = await api(`/assets/${encodeURIComponent(id)}`, { method: "PUT", body: { sprites: keep } });
    }
    let n = 0;
    for (const p of sheet.parts) {
      $("#sh-status").textContent = `Import ${++n}/${sheet.parts.length}…`;
      const q = new URLSearchParams({ keep: "true", crop: "false", source: "planche", angle: p.angle, style, pose: p.label, expression: "neutre" });
      if (p.anim) { q.set("anim", p.anim); q.set("frame", p.frame); q.set("frames", p.frames); q.set("duration", p.duration); }
      const blob = await new Promise((r) => p.canvas.toBlob(r, "image/png"));
      const res = await fetch(`/api/assets/${encodeURIComponent(id)}/sprites/upload?${q}`, { method: "POST", body: blob });
      if (!res.ok) throw new Error((await res.json()).detail);
      state.assets[id] = (await res.json()).asset;
    }
    for (const e of state.scene.entities) if (e.asset === id) { e.autoAngle = true; e.viewStyle = style; }
    renderLibrary();
    changed({ images: true, inspector: true });
    $("#sh-status").textContent = `${sheet.parts.length} sprites importés. En 2D, la rotation choisit la direction et l'instant l'image.`;
  } catch (err) {
    $("#sh-status").textContent = err.message;
    ev.target.disabled = false;
  }
});

// ===================================================== éditeur de matériaux
let matEditor = null;
let spriteEditor = null;
async function openMaterials(assetId) {
  try {
    const { MaterialEditor } = await import("./engine/materials/editor.js");
    matEditor ||= new MaterialEditor($("#mat-editor"), fileUrl);
    const result = await matEditor.open(state.assets[assetId]);
    if (!result) return;
    status("Enregistrement des matériaux…");
    const a = state.assets[assetId];
    const { toGLB, toSprite, KINDS } = await import("./engine/procedural/index.js");
    // une créature procédurale : on réécrit son .glb (parties nommées), sans y figer les réglages
    if (a.procedural && KINDS[a.procedural.kind]) {
      await KINDS[a.procedural.kind].prepare?.(a.procedural.options);
      const glb = await toGLB(KINDS[a.procedural.kind].build(a.procedural.options));
      const res = await fetch(`/api/assets/${encodeURIComponent(assetId)}/model`, { method: "POST", body: glb });
      if (!res.ok) throw new Error((await res.json()).detail);
    }
    await api(`/assets/${encodeURIComponent(assetId)}`, { method: "PUT", body: { materials: result.overrides } });
    if (result.paint) {
      const res = await fetch(`/api/assets/${encodeURIComponent(assetId)}/paint`, { method: "POST", body: result.paint });
      if (!res.ok) throw new Error((await res.json()).detail);
    }
    // le sprite 2D suit les nouveaux matériaux
    const sprite = await toSprite(result.object);
    const res = await fetch(`/api/assets/${encodeURIComponent(assetId)}/sprites/upload?replace=true&pose=dressé`, { method: "POST", body: sprite });
    if (!res.ok) throw new Error((await res.json()).detail);
    state.assets[assetId] = await api(`/assets/${encodeURIComponent(assetId)}`);
    renderer.images.clear(); // forcer le rechargement du sprite remplacé
    renderLibrary();
    await reloadImages();
    status(`Matériaux de « ${a.name} » enregistrés.`);
  } catch (err) {
    status(err.message, true);
  }
}

// ================================================================== entités
function entity(key) {
  return state.scene.entities.find((e) => e.key === key);
}

function addEntity(assetId, spritePath, at) {
  const a = state.assets[assetId];
  if (!a || !a.sprites.length) return;
  const e = {
    key: `${assetId}-${Date.now().toString(36)}`, asset: assetId, sprite: spritePath || a.sprites[0].path,
    x: at?.x ?? (Math.random() - 0.5) * 2, z: at?.z ?? 6, height: a.height || 1.7, lift: 0, flip: false,
  };
  state.scene.entities.push(e);
  state.selected = e.key;
  changed({ images: true, inspector: true });
  renderTrack();
  status(`« ${a.name} » ajouté à la scène.`);
}

// --------------------------------------------------------- souris / clavier
function canvasPoint(ev) {
  const c = $("#canvas");
  const r = c.getBoundingClientRect();
  return { x: ((ev.clientX - r.left) * c.width) / r.width, y: ((ev.clientY - r.top) * c.height) / r.height };
}

function cam() {
  const c = $("#canvas");
  return camera(state.scene, c.width, c.height);
}

$("#canvas").addEventListener("pointerdown", (ev) => {
  if (!state.scene) return;
  const p = canvasPoint(ev);
  const c = cam();
  const tol = 7 * ($("#canvas").width / $("#canvas").clientWidth);

  // déplacer l'horizon
  if (state.helpers.horizon && Math.abs(p.y - c.horizon) < tol && !hitAt(p)) {
    dragLoop(ev, (q) => {
      state.scene.camera.horizon = Math.max(0.05, Math.min(0.95, q.y / $("#canvas").height));
      changed();
    }, () => renderInspector());
    return;
  }

  const hit = hitAt(p);
  state.selected = hit?.key || null;
  renderInspector();
  redraw();
  renderTrack();
  if (!hit) return;
  const e = entity(hit.key);
  const off = { x: p.x - hit.feet.x, y: p.y - hit.feet.y };
  dragLoop(ev, (q) => {
    const g = cam().unproject(q.x - off.x, q.y - off.y, e.lift || 0);
    if (!g) return;
    e.x = +g.x.toFixed(3);
    e.z = +Math.max(0.6, Math.min(300, g.z)).toFixed(3);
    changed();
  }, () => renderInspector());
});

function hitAt(p) {
  // les entités les plus proches sont dessinées en dernier : on teste à l'envers
  return [...state.hits].reverse().find((h) => p.x >= h.x && p.x <= h.x + h.w && p.y >= h.y && p.y <= h.y + h.h);
}

function dragLoop(ev, onMove, onEnd) {
  ev.preventDefault();
  const move = (m) => onMove(canvasPoint(m));
  const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); onEnd?.(); };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

$("#canvas").addEventListener("wheel", (ev) => {
  const e = state.selected && entity(state.selected);
  if (!e) return;
  ev.preventDefault();
  const f = ev.deltaY < 0 ? 1.04 : 1 / 1.04;
  if (ev.shiftKey) e.lift = +Math.max(0, (e.lift || 0) + (ev.deltaY < 0 ? 0.05 : -0.05)).toFixed(2);
  else e.height = +Math.max(0.05, e.height * f).toFixed(3);
  changed({ inspector: true });
}, { passive: false });

$("#canvas").addEventListener("dragover", (ev) => { ev.preventDefault(); $("#canvas").classList.add("drag-over"); });
$("#canvas").addEventListener("dragleave", () => $("#canvas").classList.remove("drag-over"));
$("#canvas").addEventListener("drop", (ev) => {
  ev.preventDefault();
  $("#canvas").classList.remove("drag-over");
  const id = ev.dataTransfer.getData("text/argla-asset");
  if (!id) return;
  const at = cam().unproject(canvasPoint(ev).x, canvasPoint(ev).y) || { x: 0, z: 6 };
  addEntity(id, ev.dataTransfer.getData("text/argla-sprite") || null, at);
});

window.addEventListener("keydown", (ev) => {
  if (ev.target.closest("input, textarea, select, dialog, [role=dialog]") || ev.ctrlKey || ev.metaKey || ev.altKey || !state.scene) return;
  if (ev.key === " " && !ev.target.closest("button, a, summary")) { ev.preventDefault(); play(); return; }
  if (ev.key.toLowerCase() === "k") { ev.preventDefault(); insertKey(); return; }
  if (!state.selected) return;
  const e = entity(state.selected);
  if (!e) return;
  if (ev.key === "Delete") removeSelected();
  else if (ev.key.toLowerCase() === "f") { e.flip = !e.flip; changed({ inspector: true }); }
  else if (ev.key.toLowerCase() === "d") duplicateSelected();
  else if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") { e.x += ev.key === "ArrowLeft" ? -0.05 : 0.05; changed({ inspector: true }); }
  else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") { e.z = Math.max(0.6, e.z + (ev.key === "ArrowUp" ? 0.2 : -0.2)); changed({ inspector: true }); }
  else if (ev.key === "Escape") { state.selected = null; renderInspector(); redraw(); renderTrack(); }
  else return;
  ev.preventDefault();
});

function removeSelected() {
  state.scene.entities = state.scene.entities.filter((x) => x.key !== state.selected);
  state.selected = null;
  changed({ inspector: true });
}

function duplicateSelected() {
  const e = entity(state.selected);
  const copy = { ...JSON.parse(JSON.stringify(e)), key: `${e.asset}-${Date.now().toString(36)}`, x: e.x + 0.6 };
  delete copy.keys; // la copie n'hérite pas de la trajectoire
  state.scene.entities.push(copy);
  state.selected = copy.key;
  changed({ inspector: true });
}

$("#h-grid").addEventListener("change", (e) => { state.helpers.grid = e.target.checked; redraw(); });
$("#h-horizon").addEventListener("change", (e) => { state.helpers.horizon = e.target.checked; redraw(); });
$("#h-thirds").addEventListener("change", (e) => { state.helpers.thirds = e.target.checked; fitCanvas(); });
$("#h-safe").addEventListener("change", (e) => { state.helpers.safe = e.target.checked; fitCanvas(); });

// =============================================================== inspecteur
// Panneaux repliables, comme dans Blender ; leur état ouvert / fermé est mémorisé.
const openPanels = new Set(JSON.parse(localStorage.getItem("argla.panels") || '["elements","placement","anim","decor","camera","lumiere","dialogues"]'));
function panel(id, title, body) {
  return `<details class="panel" data-panel="${id}" ${openPanels.has(id) ? "open" : ""}><summary>${title}</summary>${body}</details>`;
}

function animControls(e, a) {
  const clips = r3 ? r3.clipsOf(e.key) : {};
  const viewAnims = [...new Set((a?.sprites || []).map((s) => s.anim).filter(Boolean))];
  const names = Object.keys(clips).length ? Object.keys(clips) : [...new Set([...Object.keys(a?.clips || {}), ...Object.keys(a?.animations || {}), ...viewAnims])];
  const keys = e.keys?.length || 0;
  const exprs = r3 ? r3.exprsOf(e.key) : {};
  const exprHtml = Object.keys(exprs).length
    ? `<label class="field wide"><span>Expression</span><select id="e-expr"><option value="">neutre</option>${Object.entries(exprs).map(([k, l]) => `<option value="${esc(k)}" ${k === e.expression ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
      ${e.expression ? slider("entity", "expressionAmount", "Intensité", 0, 1, 0.05) : ""}`
    : "";
  return `${exprHtml}
    ${names.length ? `<label class="field wide"><span>Mouvement</span><select id="e-anim"><option value="">aucun (pose de base)</option>${names.map((n) => `<option ${n === e.animation ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label>
      ${e.animation ? slider("entity", "animTime", "Départ", 0, ((clips[e.animation] || a?.clips?.[e.animation] || (a?.sprites || []).find((s) => s.anim === e.animation)?.duration || 2)).toFixed(2), 0.01)
        + slider("entity", "animSpeed", "Vitesse", 0, 3, 0.05) : ""}` : `<p class="muted">Pas de mouvement pour cet asset (créez des sprites animés ou un modèle 3D animé).</p>`}
    <label class="field wide"><span>Trajectoire</span><span><input type="checkbox" id="e-follow" ${e.followPath ? "checked" : ""}> s'oriente dans le sens du déplacement</span></label>
    <p class="muted">${keys ? `${keys} clé(s) d'animation : modifier l'élément à un autre instant de la timeline ajoute une clé.` : "Pour le déplacer dans le temps : placez-le, « ◆ Clé sur la sélection », avancez la timeline, déplacez-le."}</p>
    ${keys ? `<div class="actions"><button id="e-clearkeys" class="danger">Effacer ses ${keys} clés</button></div>` : ""}`;
}

// ------------------------------------------------------------ physique et forces
function physicsControls(e) {
  const b = e.physics || PH.BODY_DEFAULTS;
  const mode = b.mode || "aucune";
  return `<label class="field wide"><span>Corps</span><select id="e-phys">${[["aucune", "aucun (non simulé)"], ["dynamique", "dynamique (tombe, rebondit, est poussé)"], ["fixe", "fixe (obstacle)"]].map(([v, l]) => `<option value="${v}" ${v === mode ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    ${mode === "aucune" ? `<p class="muted">Rendez l'élément dynamique pour qu'il subisse la gravité, le vent et les forces de la scène.</p>` : `
      ${slider("entity.physics", "width", "Largeur (× taille)", 0.05, 1, 0.01)}
      ${mode === "dynamique" ? `
        ${slider("entity.physics", "mass", "Masse", 0.1, 500, 0.1, "kg")}
        ${slider("entity.physics", "bounce", "Rebond", 0, 1, 0.01)}
        ${slider("entity.physics", "friction", "Frottement", 0, 1.5, 0.01)}
        ${slider("entity.physics", "vx", "Élan gauche / droite", -15, 15, 0.1, "m/s")}
        ${slider("entity.physics", "vz", "Élan en profondeur", -15, 15, 0.1, "m/s")}
        ${slider("entity.physics", "vy", "Élan vers le haut", -15, 15, 0.1, "m/s")}
        ${slider("entity.physics", "spin", "Rotation", -720, 720, 5, "°/s")}
        <div class="actions"><button id="e-push">+ Poussée sur cet élément</button></div>` : ""}
      <p class="muted">Simulez dans « Physique et forces » (réglages de la scène) : le mouvement devient des clés.</p>`}`;
}

function forcesPanel(s) {
  const F = PH.forcesOf(s);
  const names = entityNames();
  const tl = TL.timelineOf(s);
  const num = (i, k, label, step = 0.1, min = "") => `<label>${label} <input type="number" step="${step}" ${min !== "" ? `min="${min}"` : ""} data-force="${i}" data-k="${k}" value="${F.items[i][k] ?? 0}"></label>`;
  const items = F.items.map((f, i) => `<div class="line-item force-item" role="group" aria-label="Force ${i + 1} : ${esc(PH.FORCE_TYPES[f.type]?.label || f.type)}">
      <b>${esc(PH.FORCE_TYPES[f.type]?.label || f.type)}</b>
      <button data-force-del="${i}" aria-label="Supprimer la force ${i + 1}" title="Supprimer">✕</button>
      ${num(i, "t", "Instant (s)", 0.05, 0)}
      ${PH.FORCE_TYPES[f.type]?.instant ? "" : num(i, "d", "Durée (s)", 0.1, 0)}
      ${f.type === "poussee" ? `<label>Élément <select data-force="${i}" data-k="target"><option value="">tous dans le rayon</option>${s.entities.map((e) => `<option value="${esc(e.key)}" ${e.key === f.target ? "selected" : ""}>${esc(names[e.key])}</option>`).join("")}</select></label>
        ${num(i, "dx", "Vers la droite")}${num(i, "dy", "Vers le haut")}${num(i, "dz", "En profondeur")}` : ""}
      ${f.type === "rafale" ? `${num(i, "dx", "Direction x")}${num(i, "dz", "Direction z")}` : ""}
      ${f.type !== "poussee" || !f.target ? `${num(i, "x", "Position x")}${num(i, "z", "Profondeur")}${f.type === "poussee" || f.type === "rafale" ? "" : num(i, "lift", "Hauteur", 0.1, 0)}${num(i, "radius", "Rayon (m)", 0.1, 0)}` : ""}
      ${num(i, "strength", f.type === "poussee" ? "Multiplicateur" : "Force", 0.5)}
    </div>`).join("");
  return `${slider("forces", "gravity", "Gravité", 0, 30, 0.01, "m/s²")}
    ${slider("forces", "drag", "Résistance de l'air", 0, 3, 0.01)}
    ${slider("forces.wind", "x", "Vent gauche / droite", -25, 25, 0.1, "m/s")}
    ${slider("forces.wind", "z", "Vent en profondeur", -25, 25, 0.1, "m/s")}
    ${slider("forces.wind", "gust", "Rafales", 0, 1, 0.01)}
    <p class="muted">Le vent fait aussi onduler cheveux, capes et écharpes des modèles 3D.</p>
    <div class="lines">${items}</div>
    <div class="actions"><label class="sr-only" for="s-force-type">Type de force</label><select id="s-force-type">${Object.entries(PH.FORCE_TYPES).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join("")}</select><button id="s-force-add">+ Force à l'instant courant</button></div>
    <div class="actions">
      <label>Simuler pendant (s) <input type="number" id="s-sim-dur" min="0.2" max="120" step="0.1" value="${Math.max(0.5, +(tl.duration - state.time).toFixed(1))}"></label>
      <button id="s-simulate" class="primary">Simuler et poser les clés</button>
    </div>
    <p class="muted">${s.entities.filter((e) => e.physics?.mode === "dynamique").length} élément(s) dynamique(s). La simulation part de l'instant courant et remplace leurs clés sur cette durée (Ctrl+Z pour annuler).</p>`;
}

function bindForces(s) {
  const F = PH.forcesOf(s);
  $("#inspector").querySelectorAll("[data-force]").forEach((el) => el.addEventListener("change", () => {
    const f = F.items[+el.dataset.force];
    f[el.dataset.k] = el.dataset.k === "target" ? el.value || null : +el.value || 0;
    changed({ inspector: el.dataset.k === "target" });
  }));
  $("#inspector").querySelectorAll("[data-force-del]").forEach((b) => b.addEventListener("click", () => { F.items.splice(+b.dataset.forceDel, 1); changed({ inspector: true }); }));
  $("#s-force-add").addEventListener("click", () => {
    const sel = state.selected && entity(state.selected);
    const center = sel || { x: 0, z: Math.max(2, s.camera?.focus || 6) };
    F.items.push(PH.newForce($("#s-force-type").value, center, state.time));
    changed({ inspector: true });
  });
  $("#s-simulate").addEventListener("click", () => {
    if (!s.entities.some((e) => e.physics?.mode === "dynamique")) { status("Aucun élément dynamique : sélectionnez un élément, panneau « Physique », corps « dynamique ».", true); return; }
    const from = state.time, to = from + Math.max(0.2, +$("#s-sim-dur").value || 2);
    TL.applyTime(s, from);
    const n = PH.bake(s, { from, to });
    const tl = TL.timelineOf(s);
    if (to > tl.duration) tl.duration = +to.toFixed(2);
    TL.applyTime(s, state.time);
    changed({ inspector: true });
    renderTrack();
    status(`Simulation : ${n} élément(s) animé(s) de ${from.toFixed(2)} à ${to.toFixed(2)} s. Lisez la timeline pour voir le résultat.`);
  });
}

// Champ réglable : [chemin, libellé, min, max, pas, unité]
function slider(obj, key, label, min, max, step, unit = "") {
  return `<label class="field"><span>${label}</span><input type="range" data-obj="${obj}" data-key="${key}" min="${min}" max="${max}" step="${step}" data-unit="${unit}"><span class="val" aria-hidden="true"></span></label>`;
}
function color(obj, key, label) {
  return `<label class="field wide"><span>${label}</span><input type="color" data-obj="${obj}" data-key="${key}"></label>`;
}

function target(objPath) {
  if (objPath === "entity") {
    const e = entity(state.selected);
    if (e && e.rotation === undefined) e.rotation = 0;
    if (e && e.animTime === undefined) e.animTime = 0;
    if (e && e.animSpeed === undefined) e.animSpeed = 1;
    if (e && e.expressionAmount === undefined) e.expressionAmount = 1;
    return e;
  }
  if (objPath === "entity.physics") return PH.bodyOf(entity(state.selected));
  if (objPath.startsWith("force.")) return PH.forcesOf(state.scene).items[+objPath.slice(6)];
  return objPath.split(".").reduce((o, k) => o[k], state.scene);
}

function outliner() {
  const names = entityNames();
  const items = [...state.scene.entities].sort((x, y) => x.z - y.z);
  return items.length
    ? `<ul class="outliner" aria-label="Éléments de la scène, du plus proche au plus lointain">${items.map((e) =>
        `<li><button data-sel="${esc(e.key)}" aria-current="${e.key === state.selected}">${esc(names[e.key])}<span class="tag">${e.keys?.length ? "◆ " : ""}${e.z.toFixed(1)} m</span></button></li>`).join("")}</ul>`
    : `<p class="muted">Aucun élément : choisissez un asset dans la bibliothèque puis « Ajouter à la scène ».</p>`;
}

function dialoguePanel() {
  const s = state.scene;
  const names = entityNames();
  const lines = s.lines || [];
  const who = (l, i) => `<select data-line="${i}" data-k="who" aria-label="Qui parle (réplique ${i + 1})"><option value="">Narrateur</option>${s.entities.map((e) => `<option value="${esc(e.key)}" ${e.key === l.who ? "selected" : ""}>${esc(names[e.key])}</option>`).join("")}</select>`;
  return `<label class="field wide"><span>Affichage</span><select id="s-dstyle">${Object.entries(DIALOGUE_STYLES).map(([k, v]) => `<option value="${k}" ${k === (s.dialogueStyle || "vn") ? "selected" : ""}>${v}</option>`).join("")}</select></label>
    <div class="lines">${lines.map((l, i) => `<div class="line-item" role="group" aria-label="Réplique ${i + 1}">
      <label>Qui ${who(l, i)}</label>
      <label>Début (s) <input type="number" min="0" step="0.1" data-line="${i}" data-k="t" value="${l.t}"></label>
      <button data-line-del="${i}" aria-label="Supprimer la réplique ${i + 1}" title="Supprimer">✕</button>
      <textarea rows="2" data-line="${i}" data-k="text" aria-label="Texte de la réplique ${i + 1}">${esc(l.text)}</textarea>
      <label>Durée (s) <input type="number" min="0.5" step="0.1" data-line="${i}" data-k="d" value="${l.d ?? 3}"></label>
      <button data-line-go="${i}">Aller à l'instant</button></div>`).join("")}</div>
    <div class="actions"><button id="s-addline">+ Réplique à l'instant courant</button></div>
    <p class="muted">Les répliques s'affichent dans l'image 2D, la vidéo et l'export Ren'Py.</p>`;
}

function renderInspector() {
  const ins = $("#inspector");
  const s = state.scene;
  if (!s) { ins.innerHTML = ""; return; }
  const e = state.selected && entity(state.selected);
  const sceneTitle = `<h2 id="ins-title" class="panel-title">${e ? "Élément sélectionné" : "Réglages de la scène"}</h2>`;

  if (e) {
    const a = state.assets[e.asset];
    const hasViews = a?.sprites.some((sp) => sp.angle != null);
    ins.innerHTML = `${sceneTitle}
      <div class="ent-head"><b>${esc(entityNames()[e.key])}</b><button id="e-back">← Scène</button></div>
      <label class="field wide"><span>Nom</span><input id="e-label" value="${esc(e.label || "")}" placeholder="${esc(a?.name || "")}"></label>
      ${a?.sprites.length > 1 ? `<label class="field wide"><span>Sprite</span><select id="e-sprite">${a.sprites.map((sp) => `<option value="${esc(sp.path)}" ${sp.path === e.sprite ? "selected" : ""}>${esc(sp.expression)} · ${esc(sp.pose)}</option>`).join("")}</select></label>` : ""}
      ${panel("placement", "Placement (mètres)", `
        ${slider("entity", "x", "Gauche / droite", -15, 15, 0.01)}
        ${slider("entity", "z", "Profondeur", 0.6, 60, 0.01)}
        ${slider("entity", "height", "Taille", 0.05, 6, 0.01)}
        ${slider("entity", "lift", "Hauteur du sol", 0, 5, 0.01)}
        ${slider("entity", "rotation", hasViews ? "Rotation" : "Rotation (3D)", -180, 180, 1, "°")}
        <label class="field wide"><span>Retourner</span><span><input type="checkbox" id="e-flip" ${e.flip ? "checked" : ""}> miroir (F)</span></label>`)}
      ${hasViews ? panel("vues", "Vues et style", `<label class="field wide"><span>Vues 3D</span><span><input type="checkbox" id="e-auto" ${e.autoAngle ? "checked" : ""}> angle et pose automatiques en 2D</span></label>
        ${(() => { const st = [...new Set(a.sprites.filter((sp) => sp.angle != null).map((sp) => sp.style || "3d"))]; return st.length > 1 ? `<label class="field wide"><span>Style</span><select id="e-vstyle">${st.map((x) => `<option value="${x}" ${x === (e.viewStyle || st[0]) ? "selected" : ""}>${{ "3d": "Rendu 3D", anime: "Anime", pixel: "Pixel art", realiste: "Réaliste" }[x] || x}</option>`).join("")}</select></label>` : ""; })()}`) : ""}
      ${panel("anim", "Animation", animControls(e, a))}
      ${panel("physique", "Physique", physicsControls(e))}
      <div class="actions"><button id="e-dup">Dupliquer (D)</button><button id="e-front">Rapprocher</button><button id="e-say">💬 Faire parler</button><button id="e-del" class="danger">Retirer (Suppr)</button></div>`;
    $("#e-auto")?.addEventListener("change", (ev) => { e.autoAngle = ev.target.checked; changed({ images: true }); });
    $("#e-vstyle")?.addEventListener("change", (ev) => { e.viewStyle = ev.target.value; changed({ images: true }); });
    $("#e-anim")?.addEventListener("change", (ev) => { e.animation = ev.target.value || null; e.animTime = 0; if (e.animation && hasViews) e.autoAngle = true; changed({ inspector: true, images: true }); });
    $("#e-follow").addEventListener("change", (ev) => { e.followPath = ev.target.checked; if (hasViews) e.autoAngle = true; TL.applyTime(s, state.time); changed({ inspector: true, images: true }); });
    $("#e-clearkeys")?.addEventListener("click", () => { delete e.keys; changed({ inspector: true }); renderTrack(); });
    $("#e-expr")?.addEventListener("change", (ev) => { e.expression = ev.target.value || null; changed({ inspector: true }); });
    $("#e-phys")?.addEventListener("change", (ev) => { PH.bodyOf(e).mode = ev.target.value; changed({ inspector: true }); });
    $("#e-push")?.addEventListener("click", () => { PH.forcesOf(s).items.push(PH.newForce("poussee", e, state.time)); openPanels.add("forces"); changed(); status("Poussée ajoutée à la scène (panneau « Physique et forces »)."); });
    $("#e-label").addEventListener("change", (ev) => { e.label = ev.target.value.trim() || undefined; changed({ inspector: true }); });
    $("#e-back").addEventListener("click", () => { state.selected = null; renderInspector(); redraw(); renderTrack(); $("#inspector").focus(); });
    $("#e-sprite")?.addEventListener("change", (ev) => { e.sprite = ev.target.value; changed({ images: true }); });
    $("#e-flip").addEventListener("change", (ev) => { e.flip = ev.target.checked; changed(); });
    $("#e-dup").addEventListener("click", duplicateSelected);
    $("#e-front").addEventListener("click", () => { e.z = Math.max(0.6, e.z * 0.8); changed({ inspector: true }); });
    $("#e-say").addEventListener("click", () => addLine(e.key));
    $("#e-del").addEventListener("click", removeSelected);
  } else {
    const decors = Object.values(state.assets).filter((a) => a.type === "decor");
    ins.innerHTML = `${sceneTitle}
      ${panel("elements", "Éléments de la scène", outliner())}
      ${panel("decor", "Décor", `
        <label class="field wide"><span>Fond</span><select id="s-backdrop"><option value="">(ciel procédural)</option>${decors.map((d) => `<option value="${esc(d.id)}" ${d.id === s.backdrop ? "selected" : ""}>${esc(d.name)}</option>`).join("")}</select></label>
        <label class="field wide"><span>Relief</span><span><input type="checkbox" id="s-relief" ${s.backdropRelief !== false ? "checked" : ""}> utiliser la profondeur du décor</span></label>`)}
      ${panel("camera", "Caméra", `
        ${slider("camera", "fov", "Focale (champ)", 15, 90, 1, "°")}
        ${slider("camera", "height", "Hauteur des yeux", 0.2, 10, 0.05, "m")}
        ${slider("camera", "horizon", "Horizon", 0.05, 0.95, 0.005)}
        <label class="field wide"><span>Cadrage</span><select id="s-shot"><option value="">— plan type —</option><option value="large">Plan large</option><option value="ensemble">Plan d'ensemble</option><option value="americain">Plan américain</option><option value="rapproche">Plan rapproché</option><option value="plongee">Plongée</option><option value="contre">Contre-plongée</option></select></label>
        <label class="field wide"><span>Format</span><select id="s-format">${[["1536x1024", "3:2 (1536 × 1024)"], ["1920x1080", "16:9 (1920 × 1080)"], ["1080x1920", "9:16 vertical (1080 × 1920)"], ["1024x1024", "carré (1024 × 1024)"], ["2048x858", "cinémascope 2,39:1"]].map(([v, l]) => `<option value="${v}" ${v === `${s.width}x${s.height}` ? "selected" : ""}>${l}</option>`).join("")}</select></label>`)}
      ${panel("lumiere", "Lumière", `
        <label class="field wide"><span>Ambiance</span><select id="s-preset">${Object.keys(LIGHT_PRESETS).map((pr) => `<option ${pr === s.light.preset ? "selected" : ""}>${pr}</option>`).join("")}</select></label>
        ${color("light", "color", "Couleur")}
        ${slider("light", "intensity", "Intensité", 0, 2, 0.01)}
        ${slider("light", "azimuth", "Direction", -180, 180, 1, "°")}
        ${slider("light", "elevation", "Hauteur du soleil", 3, 89, 1, "°")}
        ${color("light", "ambient", "Lumière ambiante")}
        <label class="field wide"><span>Ambiante auto</span><input type="checkbox" id="s-autoamb" ${s.light.autoAmbient ? "checked" : ""}></label>`)}
      ${panel("atmo", "Atmosphère", `${color("atmosphere", "fog", "Brume")}${slider("atmosphere", "density", "Densité", 0, 0.2, 0.001)}`)}
      ${panel("objectif", "Objectif", `${slider("lens", "aperture", "Flou d'arrière-plan", 0, 3, 0.01)}${slider("lens", "focus", "Mise au point", 1, 40, 0.1, "m")}`)}
      ${panel("rendu", "Rendu final", `
        <label class="field wide"><span>Étalonnage</span><select id="s-grade">${GRADES.map((g) => `<option ${g === s.post.grade ? "selected" : ""}>${g}</option>`).join("")}</select></label>
        ${slider("post", "exposure", "Exposition", 0.4, 1.8, 0.01)}
        ${slider("post", "contrast", "Contraste", 0.5, 1.8, 0.01)}
        ${slider("post", "saturation", "Saturation", 0, 2, 0.01)}
        ${slider("post", "bloom", "Halo (bloom)", 0, 1, 0.01)}
        ${slider("post", "vignette", "Vignettage", 0, 0.9, 0.01)}
        ${slider("post", "grain", "Grain", 0, 0.3, 0.005)}`)}
      ${panel("forces", `Physique et forces (${PH.forcesOf(s).items.length})`, forcesPanel(s))}
      ${panel("dialogues", `Dialogues (${(s.lines || []).length})`, dialoguePanel())}
      <div class="actions"><button id="s-rename">Renommer la scène</button><button id="s-dup">Dupliquer la scène (plan suivant)</button><button id="s-del" class="danger">Supprimer la scène</button></div>`;
    ins.querySelectorAll("[data-sel]").forEach((b) => b.addEventListener("click", () => select(b.dataset.sel)));
    $("#s-backdrop").addEventListener("change", (ev) => {
      s.backdrop = ev.target.value || null;
      const d = state.assets[s.backdrop];
      if (d?.horizon) s.camera.horizon = d.horizon;
      changed({ images: true, inspector: true });
    });
    $("#s-relief").addEventListener("change", (ev) => { s.backdropRelief = ev.target.checked; changed({ images: true }); });
    $("#s-preset").addEventListener("change", (ev) => { applyPreset(s, ev.target.value); changed({ inspector: true }); });
    $("#s-grade").addEventListener("change", (ev) => { s.post.grade = ev.target.value; changed(); });
    $("#s-autoamb").addEventListener("change", (ev) => { s.light.autoAmbient = ev.target.checked; changed(); });
    $("#s-shot").addEventListener("change", (ev) => { applyShot(ev.target.value); changed({ inspector: true }); });
    $("#s-format").addEventListener("change", (ev) => { const [w, h] = ev.target.value.split("x").map(Number); s.width = w; s.height = h; fitCanvas(); changed({ inspector: true }); });
    $("#s-dstyle").addEventListener("change", (ev) => { s.dialogueStyle = ev.target.value; changed(); });
    $("#s-addline").addEventListener("click", () => addLine(null));
    bindForces(s);
    ins.querySelectorAll("[data-line]").forEach((el) => el.addEventListener("change", () => {
      const l = s.lines[+el.dataset.line];
      l[el.dataset.k] = el.dataset.k === "text" || el.dataset.k === "who" ? el.value || (el.dataset.k === "who" ? null : "") : Math.max(0, +el.value || 0);
      s.lines.sort((x, y) => x.t - y.t);
      changed();
      renderTrack();
    }));
    ins.querySelectorAll("[data-line-del]").forEach((b) => b.addEventListener("click", () => { s.lines.splice(+b.dataset.lineDel, 1); changed({ inspector: true }); renderTrack(); }));
    ins.querySelectorAll("[data-line-go]").forEach((b) => b.addEventListener("click", () => setTime(s.lines[+b.dataset.lineGo].t)));
    $("#s-rename").addEventListener("click", async () => {
      const name = prompt("Nouveau nom", s.name);
      if (!name) return;
      s.name = name;
      await save();
      loadScenes(s.id);
    });
    $("#s-dup").addEventListener("click", async () => {
      await save();
      const name = prompt("Nom du nouveau plan ?", `${s.name} (2)`);
      if (!name) return;
      const copy = await api("/scenes", { method: "POST", body: { name } });
      const { id } = copy;
      await api(`/scenes/${encodeURIComponent(id)}`, { method: "PUT", body: { ...JSON.parse(JSON.stringify(s)), id, name, render: undefined, videos: [] } });
      await loadScenes(id);
      status(`Plan « ${name} » créé à partir de « ${s.name} ».`);
    });
    $("#s-del").addEventListener("click", async () => {
      if (!confirm(`Supprimer la scène « ${s.name} » ? Les assets sont conservés.`)) return;
      await api(`/scenes/${encodeURIComponent(s.id)}`, { method: "DELETE" });
      state.scene = null;
      loadScenes();
    });
  }

  ins.querySelectorAll("details.panel").forEach((d) => d.addEventListener("toggle", () => {
    if (d.open) openPanels.add(d.dataset.panel); else openPanels.delete(d.dataset.panel);
    localStorage.setItem("argla.panels", JSON.stringify([...openPanels]));
  }));
  // relier sliders et couleurs à la scène
  ins.querySelectorAll("input[type=range][data-obj]").forEach((el) => {
    const obj = target(el.dataset.obj), key = el.dataset.key;
    const show = () => {
      const txt = (+obj[key]).toFixed(el.step < 0.01 ? 3 : el.step < 1 ? 2 : 0) + (el.dataset.unit ? ` ${el.dataset.unit}` : "");
      el.nextElementSibling.textContent = txt;
      el.setAttribute("aria-valuetext", txt);
    };
    el.value = obj[key];
    show();
    el.addEventListener("input", () => { obj[key] = +el.value; show(); changed({ images: false }); });
  });
  ins.querySelectorAll("input[type=color][data-obj]").forEach((el) => {
    const obj = target(el.dataset.obj);
    el.value = obj[el.dataset.key];
    el.addEventListener("input", () => { obj[el.dataset.key] = el.value; changed(); });
  });
}

/** Plans types du cinéma : réglent focale, hauteur et horizon de la caméra. */
function applyShot(kind) {
  const c = state.scene.camera;
  const shots = {
    large: { fov: 60, height: 1.7, horizon: 0.45 }, ensemble: { fov: 45, height: 1.6, horizon: 0.5 },
    americain: { fov: 32, height: 1.4, horizon: 0.42 }, rapproche: { fov: 20, height: 1.5, horizon: 0.38 },
    plongee: { fov: 45, height: 4.5, horizon: 0.18 }, contre: { fov: 50, height: 0.5, horizon: 0.82 },
  };
  if (shots[kind]) Object.assign(c, shots[kind]);
}

function select(key) {
  state.selected = key;
  renderInspector();
  redraw();
  renderTrack();
  if (r3) r3.setSelected(key);
  $("#inspector").focus();
}

function addLine(who) {
  const s = state.scene;
  s.lines ||= [];
  const text = prompt(who ? `Réplique de ${entityNames()[who]} :` : "Texte du narrateur :", "");
  if (!text) return;
  s.lines.push({ t: +state.time.toFixed(2), d: Math.max(2, Math.min(8, text.length / 15)), who, text });
  s.lines.sort((x, y) => x.t - y.t);
  openPanels.add("dialogues");
  changed({ inspector: true });
  renderTrack();
}

// ================================================================= timeline
const fmtT = (t) => `${t.toFixed(2).replace(".", ",")} s`;

function syncTimelineUI() {
  const tl = TL.timelineOf(state.scene);
  const slider = $("#tl-time");
  slider.max = tl.duration;
  slider.step = 1 / tl.fps;
  slider.value = state.time;
  slider.setAttribute("aria-valuetext", fmtT(state.time));
  $("#tl-time-val").textContent = fmtT(state.time);
  $("#tl-dur").value = tl.duration;
  $("#tl-loop").checked = tl.loop !== false;
  const e = state.selected && entity(state.selected);
  $("#tl-key").disabled = !e;
  $("#tl-unkey").disabled = !hasKeyHere();
}

function hasKeyHere() {
  const tol = 0.5 / TL.timelineOf(state.scene).fps;
  const e = state.selected && entity(state.selected);
  const list = e ? e.keys : state.scene.cameraKeys;
  return !!list?.some((k) => Math.abs(k.t - state.time) < tol);
}

/** Piste : clés de la sélection (ou de toute la scène), clés caméra, répliques. */
function renderTrack() {
  if (!state.scene) return;
  const dur = TL.timelineOf(state.scene).duration;
  const pos = (t) => `${Math.min(100, (t / dur) * 100)}%`;
  const names = entityNames();
  const sel = state.selected && entity(state.selected);
  const ents = sel ? [sel] : state.scene.entities;
  const marks = [];
  for (const e of ents) for (const k of e.keys || []) marks.push(`<button class="mk" style="left:${pos(k.t)}" data-t="${k.t}" aria-label="Clé de ${esc(names[e.key])} à ${fmtT(k.t)}" title="${esc(names[e.key])} · ${fmtT(k.t)}">◆</button>`);
  for (const k of state.scene.cameraKeys || []) marks.push(`<button class="mk cam" style="left:${pos(k.t)}" data-t="${k.t}" aria-label="Clé caméra à ${fmtT(k.t)}" title="Caméra · ${fmtT(k.t)}">◆</button>`);
  for (const l of state.scene.lines || []) marks.push(`<button class="ln" style="left:${pos(l.t)};width:${Math.max(0.6, ((l.d || 3) / dur) * 100)}%" data-t="${l.t}" aria-label="Réplique à ${fmtT(l.t)} : ${esc(String(l.text).slice(0, 40))}" title="${esc((l.who ? names[l.who] + " : " : "") + l.text)}"></button>`);
  marks.push(`<span class="head" style="left:${pos(state.time)}"></span>`);
  $("#tl-track").innerHTML = marks.join("");
  $("#tl-track").querySelectorAll("[data-t]").forEach((b) => b.addEventListener("click", () => setTime(+b.dataset.t)));
  syncTimelineUI();
}

/** Place la scène à l'instant t (entités et caméra animées), sans enregistrer. */
function setTime(t, { inspector = true } = {}) {
  const tl = TL.timelineOf(state.scene);
  state.time = Math.max(0, Math.min(tl.duration, t));
  TL.applyTime(state.scene, state.time);
  redraw();
  renderTrack();
  if (inspector && !state.playing) renderInspector();
}

let playFrame = 0;
function play(on = !state.playing) {
  state.playing = on;
  $("#tl-play").textContent = on ? "⏸" : "▶";
  $("#tl-play").setAttribute("aria-label", on ? "Mettre en pause" : "Lire l'animation");
  cancelAnimationFrame(playFrame);
  if (!on) { renderInspector(); return; }
  const tl = TL.timelineOf(state.scene);
  if (state.time >= tl.duration - 1e-3) state.time = 0;
  // préchargement des images de toutes les vues (marche, directions) pour une lecture fluide en 2D
  for (const e of state.scene.entities) for (const sp of state.assets[e.asset]?.sprites || []) renderer.load(sp.path);
  let last = performance.now();
  const step = (now) => {
    if (!state.playing) return;
    let t = state.time + (now - last) / 1000;
    last = now;
    if (t >= tl.duration) {
      if (tl.loop !== false) t %= tl.duration;
      else { setTime(tl.duration, { inspector: false }); play(false); return; }
    }
    setTime(t, { inspector: false });
    playFrame = requestAnimationFrame(step);
  };
  playFrame = requestAnimationFrame(step);
}

$("#tl-play").addEventListener("click", () => play());
$("#tl-start").addEventListener("click", () => { play(false); setTime(0); });
$("#tl-time").addEventListener("input", (ev) => { if (state.playing) play(false); setTime(+ev.target.value, { inspector: false }); });
$("#tl-time").addEventListener("change", () => renderInspector());
$("#tl-dur").addEventListener("change", (ev) => {
  const tl = TL.timelineOf(state.scene);
  tl.duration = Math.max(1, Math.min(600, +ev.target.value || 6));
  if (TL.contentEnd(state.scene) > tl.duration) status(`Des clés ou répliques dépassent ${fmtT(tl.duration)} : elles ne seront pas jouées.`);
  setTime(Math.min(state.time, tl.duration));
  changed();
});
$("#tl-loop").addEventListener("change", (ev) => { TL.timelineOf(state.scene).loop = ev.target.checked; changed(); });
const jumpKey = (dir) => {
  const ts = TL.allKeyTimes(state.scene, state.selected).concat((state.scene.lines || []).map((l) => l.t)).sort((a, b) => a - b);
  const t = dir > 0 ? ts.find((x) => x > state.time + 1e-3) : [...ts].reverse().find((x) => x < state.time - 1e-3);
  if (t !== undefined) setTime(t);
};
$("#tl-prev").addEventListener("click", () => jumpKey(-1));
$("#tl-next").addEventListener("click", () => jumpKey(1));
function insertKey() {
  const e = state.selected && entity(state.selected);
  if (!e) { status("Sélectionnez d'abord un élément de la scène."); return; }
  TL.keyEntity(state.scene, e, state.time);
  status(`Clé posée pour « ${entityNames()[e.key]} » à ${fmtT(state.time)}.`);
  changed({ inspector: true });
  renderTrack();
}
$("#tl-key").addEventListener("click", insertKey);
$("#tl-camkey").addEventListener("click", () => {
  TL.keyCamera(state.scene, state.time);
  status(`Clé caméra posée à ${fmtT(state.time)} (focale, hauteur, horizon).`);
  changed();
  renderTrack();
});
$("#tl-unkey").addEventListener("click", () => {
  const e = state.selected && entity(state.selected);
  const fps = TL.timelineOf(state.scene).fps;
  const ok = e ? TL.removeKey(e.keys, state.time, fps) : TL.removeKey(state.scene.cameraKeys, state.time, fps);
  if (e && !e.keys?.length) delete e.keys;
  status(ok ? "Clé supprimée." : "Pas de clé à cet instant.");
  setTime(state.time);
  changed({ inspector: true });
});
$("#tl-line").addEventListener("click", () => addLine(state.selected || null));

// ================================================================== exports
async function renderFullPng() {
  await save();
  let blob;
  if (state.mode === "3d" && r3) {
    await r3.setScene(state.scene, state.assets);
    blob = await r3.exportPNG();
  } else {
    await renderer.prepare(state.scene, state.assets);
    const c = document.createElement("canvas");
    c.width = state.scene.width;
    c.height = state.scene.height;
    renderer.render(c, state.scene, state.assets, {});
    blob = await new Promise((r) => c.toBlob(r, "image/png"));
  }
  return api(`/scenes/${encodeURIComponent(state.scene.id)}/render`, { method: "POST", body: blob });
}

function showVideo(path) {
  const url = fileUrl(path);
  $("#lightbox-img").hidden = true;
  const v = $("#lightbox-video");
  v.hidden = false;
  v.src = url;
  v.play().catch(() => {});
  $("#lightbox-dl").href = url;
  $("#lightbox-dl").download = path.split("/").pop();
  $("#lightbox").showModal();
}

$("#video-btn").addEventListener("click", () => {
  const tl = TL.timelineOf(state.scene);
  $("#v-sec").value = tl.duration;
  $("#v-mode").value = state.mode;
  $("#v-move").value = TL.contentEnd(state.scene) > 0 ? "timeline" : state.mode === "3d" ? "sweep" : "fixed";
  $("#video-dlg").showModal();
});

/** Vidéo du rendu 2D : chaque image est calculée à l'instant voulu (timeline, animations, dialogues). */
async function record2d(seconds, onProgress) {
  if (!window.MediaRecorder) throw new Error("Ce navigateur ne sait pas enregistrer de vidéo.");
  const s = state.scene;
  const c = document.createElement("canvas");
  c.width = Math.min(1280, s.width);
  c.height = Math.round(c.width / (s.width / s.height) / 2) * 2;
  await Promise.all(s.entities.flatMap((e) => (state.assets[e.asset]?.sprites || []).map((sp) => renderer.load(sp.path))));
  await renderer.prepare(s, state.assets);
  const stream = c.captureStream(0);
  const track = stream.getVideoTracks()[0];
  const type = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m));
  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000 });
  const chunks = [];
  rec.ondataavailable = (ev) => ev.data.size && chunks.push(ev.data);
  const done = new Promise((r) => (rec.onstop = r));
  const t0 = state.time;
  rec.start(250);
  const wasPlaying = state.playing;
  state.playing = true; // effet machine à écrire des répliques
  // horloge réelle (comme la vidéo 3D) : le WebM a exactement la durée voulue
  await new Promise((resolve) => {
    const start = performance.now();
    const frame = (now) => {
      const t = Math.min(seconds, (now - start) / 1000);
      TL.applyTime(s, t);
      const view = TL.viewAt(s, t);
      const hits = renderer.render(c, view, state.assets, {});
      state.time = t;
      drawDialogue(c, TL.linesAt(s, t), { style: s.dialogueStyle || "vn", hits, names: entityNames(), progress: typewriter(TL.linesAt(s, t)) });
      track.requestFrame?.();
      onProgress?.(t / seconds);
      if (t < seconds) requestAnimationFrame(frame); else resolve();
    };
    requestAnimationFrame(frame);
  });
  state.playing = wasPlaying;
  rec.stop();
  await done;
  setTime(t0);
  return new Blob(chunks, { type: "video/webm" });
}

$("#v-go").addEventListener("click", () => busy($("#video-btn"), "Préparation de la vidéo…", async () => {
  play(false);
  await save();
  const seconds = Math.max(1, +$("#v-sec").value || 6);
  const move = $("#v-move").value;
  const onProgress = (t) => status(`Enregistrement… ${Math.round(t * 100)} %`);
  let blob;
  if ($("#v-mode").value === "2d") {
    blob = await record2d(seconds, onProgress);
  } else {
    if (state.mode !== "3d") await setMode("3d");
    if (!r3) throw new Error("Le moteur 3D n'est pas disponible.");
    const t0 = state.time;
    TL.applyTime(state.scene, 0);
    await r3.setScene(TL.viewAt(state.scene, 0), state.assets);
    const timeline = move === "timeline" || move === "fixed";
    blob = await r3.recordVideo({
      seconds, move: timeline ? "fixed" : move, onProgress,
      onFrame: timeline ? (t) => { TL.applyTime(state.scene, t); return TL.viewAt(state.scene, t); } : null,
    });
    setTime(t0);
  }
  status("Envoi de la vidéo…");
  const res = await fetch(`/api/scenes/${encodeURIComponent(state.scene.id)}/video`, { method: "POST", body: blob });
  if (!res.ok) throw new Error((await res.json()).detail);
  showVideo((await res.json()).video);
}));

// Ren'Py : décor rendu sans personnages + personnages placés comme dans l'image + répliques
$("#export-renpy").addEventListener("click", (ev) => busy(ev.target, "Export Ren'Py…", async () => {
  ev.target.closest("details").open = false;
  await save();
  const s = state.scene;
  const view = TL.viewAt(s, state.time);
  await renderer.prepare(view, state.assets);
  const c = document.createElement("canvas");
  c.width = s.width; c.height = s.height;
  renderer.render(c, { ...view, entities: [] }, state.assets, {});
  const background = c.toDataURL("image/png");
  const hits = renderer.render(Object.assign(document.createElement("canvas"), { width: s.width, height: s.height }), view, state.assets, {});
  const names = entityNames();
  const { spriteFor } = await import("./engine/render2d.js");
  const characters = hits.map((h) => {
    const e = view.entities.find((x) => x.key === h.key);
    return { key: e.key, name: names[e.key], sprite: spriteFor(e, state.assets[e.asset]), x: h.feet.x / s.width, y: h.feet.y / s.height, h: h.h / s.height, flip: !!e.flip };
  }).filter((c2) => c2.sprite);
  const lines = (s.lines || []).map((l) => ({ who: l.who || null, text: l.text }));
  const res = await fetch(`/api/scenes/${encodeURIComponent(s.id)}/renpy`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ background, characters, lines }) });
  if (!res.ok) throw new Error((await res.json()).detail);
  const url = URL.createObjectURL(await res.blob());
  const link = Object.assign(document.createElement("a"), { href: url, download: `${s.id}-renpy.zip` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  status(`Projet Ren'Py exporté : ${characters.length} personnage(s), ${lines.length} réplique(s). Copiez le dossier game/ dans un projet Ren'Py.`);
}));

function showImage(path) {
  const url = `${fileUrl(path)}?t=${Date.now()}`;
  $("#lightbox-video").pause();
  $("#lightbox-video").hidden = true;
  $("#lightbox-img").hidden = false;
  $("#lightbox-img").src = url;
  $("#lightbox-dl").href = url;
  $("#lightbox-dl").download = path.split("/").pop();
  $("#lightbox").showModal();
}

async function busy(btn, label, fn) {
  btn.disabled = true;
  status(label);
  try { await fn(); status(""); } catch (e) { status(e.message, true); } finally { btn.disabled = false; }
}

$("#export-png").addEventListener("click", (e) => busy(e.target, "Rendu pleine résolution…", async () => showImage((await renderFullPng()).image)));
$("#repaint").addEventListener("click", (e) => busy(e.target, "Passe IA en cours…", async () => {
  e.target.closest("details").open = false;
  await renderFullPng();
  showImage((await api(`/scenes/${encodeURIComponent(state.scene.id)}/repaint`, { method: "POST", body: {} })).image);
}));
$("#export-zip").addEventListener("click", async (e) => {
  e.preventDefault();
  e.target.closest("details").open = false;
  await renderFullPng();
  location.href = $("#export-zip").href;
});
$("#lightbox-close").addEventListener("click", () => { $("#lightbox-video").pause(); $("#lightbox").close(); });

$("#settings-btn").addEventListener("click", async () => {
  const s = await api("/settings");
  $("#set-style").value = s.style;
  $("#set-provider").value = s.image_provider;
  $("#set-model-provider").value = s.model_provider || "placeholder";
  $("#settings").showModal();
});
$("#settings-save").addEventListener("click", () =>
  api("/settings", { method: "PUT", body: { style: $("#set-style").value, image_provider: $("#set-provider").value, model_provider: $("#set-model-provider").value } })
);

window.addEventListener("beforeunload", () => { if ($("#save-state").textContent === "…") save(); });

// ===================================================================== init
await loadAssets();
await loadScenes();
