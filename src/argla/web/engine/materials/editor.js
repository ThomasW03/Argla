// Éditeur de matériaux : aperçu 3D du modèle, liste des parties, réglages par partie.
// Clic sur le modèle = sélectionner la partie touchée.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { applyMaterials, partsOf, currentSettings } from "./apply.js";
import { TEXTURES, previewURL } from "./textures.js";
import { KINDS } from "../procedural/index.js";
import { enablePaint, deserializePaint, serializePaint, Brush } from "./paint.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export class MaterialEditor {
  constructor(root, resolveUrl) {
    this.root = root;
    this.resolveUrl = resolveUrl;
    root.innerHTML = `
      <div class="me-head">
        <b class="me-title"></b>
        <div class="seg me-mode"><button data-mode="materials" class="active">Matériaux</button><button data-mode="paint">Peinture</button></div>
        <span class="spacer"></span>
        <span class="muted me-hint">Clic sur le modèle : choisir une partie · glisser : tourner</span>
        <button class="me-cancel">Fermer sans enregistrer</button>
        <button class="me-save primary">Enregistrer</button>
      </div>
      <div class="me-body">
        <div class="me-parts"></div>
        <div class="me-view"></div>
        <div class="me-controls"></div>
      </div>
      <div class="me-status status"></div>`;
    this.view = root.querySelector(".me-view");
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.view.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color("#2a2a31");
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.8;
    const key = new THREE.DirectionalLight(0xffffff, 2);
    key.position.set(4, 9, 7);
    key.castShadow = true;
    this.scene.add(key, new THREE.HemisphereLight(0xffffff, 0x333333, 0.4));
    const floor = new THREE.Mesh(new THREE.CircleGeometry(30, 48), new THREE.ShadowMaterial({ opacity: 0.25 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.05, 500);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    new ResizeObserver(() => this.resize()).observe(this.view);

    // clic sans glisser = sélection de la partie (mode Matériaux) ; glisser = peindre (mode Peinture)
    this.mode = "materials";
    this.undo = [];
    this.cursor = new THREE.Mesh(new THREE.RingGeometry(0.92, 1, 48), new THREE.MeshBasicMaterial({ color: 0xa78bfa, depthTest: false, transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
    this.cursor.renderOrder = 10;
    this.cursor.visible = false;
    this.scene.add(this.cursor);
    let down = null;
    const cv = this.renderer.domElement;
    cv.addEventListener("pointerdown", (e) => {
      down = [e.clientX, e.clientY];
      if (this.mode === "paint" && e.button === 0) {
        this.undo.push(this.brush.snapshot());
        if (this.undo.length > 30) this.undo.shift();
        this.painting = true;
        this.last = null;
        cv.setPointerCapture(e.pointerId);
        this.paintAt(e);
      }
    });
    cv.addEventListener("pointermove", (e) => { if (this.mode === "paint") this.paintAt(e, !this.painting); });
    cv.addEventListener("pointerup", (e) => {
      if (this.mode === "materials" && down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) this.pickAt(e);
      this.painting = false;
      down = null;
    });
    cv.addEventListener("pointerleave", () => (this.cursor.visible = false));
    root.querySelectorAll(".me-mode button").forEach((b) => b.addEventListener("click", () => this.setMode(b.dataset.mode)));
    window.addEventListener("keydown", (e) => {
      if (this.root.hidden || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z") return;
      e.preventDefault();
      const snap = this.undo.pop();
      if (snap) { this.brush.restore(snap); this.paintDirty = true; }
    });
    this.brushOpts = { mode: "color", color: "#1a1410", size: 4, strength: 0.35, hardness: 0.4, onlyPart: true };
    root.querySelector(".me-cancel").addEventListener("click", () => this.close(false));
    root.querySelector(".me-save").addEventListener("click", () => this.close(true));
  }

  resize() {
    const w = this.view.clientWidth, h = this.view.clientHeight;
    if (!w || !h) return;
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Ouvre l'éditeur ; se résout avec { overrides, object } à l'enregistrement, ou null. */
  async open(asset) {
    this.asset = asset;
    this.overrides = JSON.parse(JSON.stringify(asset.materials || {}));
    this.returnFocus = document.activeElement;
    this.root.hidden = false;
    this.root.querySelector(".me-cancel")?.focus();
    this.root.querySelector(".me-title").textContent = `Matériaux — ${asset.name}`;
    this.status("Chargement du modèle…");
    if (this.object) this.scene.remove(this.object);
    this.object = await this.loadObject(asset);
    applyMaterials(this.object, this.overrides);
    enablePaint(this.object);
    if (asset.paint) {
      try {
        const buf = await (await fetch(`${this.resolveUrl(asset.paint)}?v=${asset.paint_rev || 0}`)).arrayBuffer();
        const { skipped } = deserializePaint(this.object, buf);
        if (skipped) this.status(`${skipped} élément(s) de peinture ne correspondent plus au modèle et ont été ignorés.`, true);
      } catch (e) { this.status(`Peinture illisible : ${e.message}`, true); }
    }
    this.paintDirty = false;
    this.undo = [];
    this.scene.add(this.object);
    this.object.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.frame();
    this.brush = new Brush(this.object);
    this.modelHeight = new THREE.Box3().setFromObject(this.object).getSize(new THREE.Vector3()).y;
    this.parts = partsOf(this.object);
    this.setMode("materials");
    this.select(this.parts[0]?.name);
    this.status("");
    this.resize();
    this.running = true;
    const loop = () => { if (!this.running) return; this.controls.update(); this.renderer.render(this.scene, this.camera); requestAnimationFrame(loop); };
    loop();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  async loadObject(asset) {
    // le fichier .glb : même structure que ce que charge le rendu (la peinture s'y retrouve)
    if (asset.model) {
      const gltf = await new GLTFLoader().loadAsync(`${this.resolveUrl(asset.model)}?t=${Date.now()}`);
      return gltf.scene;
    }
    const proc = asset.procedural && KINDS[asset.procedural.kind];
    return proc.build(asset.procedural.options);
  }

  setMode(mode) {
    this.mode = mode;
    this.root.querySelectorAll(".me-mode button").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
    this.root.querySelector(".me-hint").textContent = mode === "paint"
      ? "Glisser : peindre · clic droit glissé : tourner · molette : zoom · Ctrl+Z : annuler"
      : "Clic sur le modèle : choisir une partie · glisser : tourner";
    this.controls.mouseButtons = mode === "paint"
      ? { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
      : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    this.cursor.visible = false;
    if (this.parts) this.renderControls();
  }

  /** Lance un rayon ; peint si `hoverOnly` est faux. Le cercle suit la surface. */
  paintAt(e, hoverOnly = false) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
    const hit = ray.intersectObject(this.object, true)[0];
    if (!hit) { this.cursor.visible = false; return; }
    const o = this.brushOpts;
    const radius = (o.size / 100) * this.modelHeight;
    const n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : ray.ray.direction.clone().negate();
    this.cursor.visible = true;
    this.cursor.position.copy(hit.point).addScaledVector(n, radius * 0.02);
    this.cursor.lookAt(hit.point.clone().add(n));
    this.cursor.scale.setScalar(radius);
    if (hoverOnly) return;
    if (this.last && this.last.distanceTo(hit.point) < radius * 0.25) return; // espacement des touches
    this.last = hit.point.clone();
    this.brush.stroke(hit.point, ray.ray.direction, {
      mode: o.mode, color: o.color, radius, strength: o.strength, hardness: o.hardness,
      only: o.onlyPart ? this.selected : null,
    });
    this.paintDirty = true;
  }

  frame() {
    const box = new THREE.Box3().setFromObject(this.object);
    const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
    const d = Math.max(size.x, size.y, size.z) / Math.tan(THREE.MathUtils.degToRad(15)) * 0.6;
    this.camera.position.set(c.x + d * 0.45, c.y + size.y * 0.1, c.z + d * 0.9);
    this.camera.near = d / 100;
    this.camera.far = d * 20;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(c);
    this.controls.update();
  }

  pickAt(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
    const hit = ray.intersectObject(this.object, true)[0];
    if (hit) this.select([].concat(hit.object.material)[0].name);
  }

  select(name) {
    this.selected = name;
    this.renderParts();
    this.renderControls();
    // petit éclair sur la partie choisie
    const part = this.parts.find((p) => p.name === name);
    if (!part) return;
    const mats = new Set(part.meshes.flatMap((m) => [].concat(m.material)).filter((m) => m.name === name));
    for (const m of mats) {
      if (!m.emissive) continue;
      const prev = m.emissive.clone(), prevI = m.emissiveIntensity;
      m.emissive.set("#a78bfa");
      m.emissiveIntensity = 0.8;
      setTimeout(() => { m.emissive.copy(prev); m.emissiveIntensity = prevI; }, 220);
    }
  }

  renderParts() {
    const box = this.root.querySelector(".me-parts");
    const hadFocus = box.contains(document.activeElement);
    box.innerHTML = `<h3>Parties</h3>` + this.parts.map((p) => {
      const s = currentSettings(p.material, this.overrides[p.name]);
      return `<button type="button" class="me-part ${p.name === this.selected ? "sel" : ""}" data-name="${esc(p.name)}" aria-pressed="${p.name === this.selected}">
        <span class="dot" style="background:${s.color}" aria-hidden="true"></span>${esc(p.name)}${this.overrides[p.name] ? " •<span class=\"sr-only\"> (modifiée)</span>" : ""}</button>`;
    }).join("");
    box.querySelectorAll(".me-part").forEach((el) => el.addEventListener("click", () => this.select(el.dataset.name)));
    if (hadFocus) box.querySelector(".me-part.sel")?.focus();
  }

  renderPaintControls(box) {
    const o = this.brushOpts;
    const modes = [["color", "Peindre"], ["erase", "Gommer"], ["smooth", "Lisser le relief"], ["relief", "Remettre le relief"]];
    const swatches = ["#1a1410", "#3b2a1a", "#f4efe6", "#d8a93f", "#7a0f1f", "#4a5a2a", "#2b3f7a", "#9a9fa8"];
    const slider = (k, label, min, max, step) => `<label class="field"><span>${label}</span><input type="range" data-b="${k}" min="${min}" max="${max}" step="${step}" value="${o[k]}"><span class="val">${(+o[k]).toFixed(2)}</span></label>`;
    box.innerHTML = `
      <h3>Pinceau</h3>
      <div class="me-brushmodes">${modes.map(([k, l]) => `<button type="button" data-m="${k}" class="${o.mode === k ? "primary" : ""}" aria-pressed="${o.mode === k}">${l}</button>`).join("")}</div>
      ${o.mode === "color" ? `
        <label class="field wide"><span>Couleur</span><input type="color" data-b="color" value="${o.color}"></label>
        <div class="me-swatches" role="group" aria-label="Couleurs proposées">${swatches.map((c) => `<button type="button" data-c="${c}" style="background:${c}" title="${c}" aria-label="Couleur ${c}" aria-pressed="${o.color === c}"></button>`).join("")}</div>
        <p class="muted">Astuce : un brun très sombre à faible force fait une salissure ou de l'usure.</p>` : ""}
      ${slider("size", "Taille (% hauteur)", 0.5, 25, 0.5)}
      ${slider("strength", "Force", 0.02, 1, 0.01)}
      ${slider("hardness", "Dureté du bord", 0, 0.95, 0.05)}
      <label class="field wide"><span>Limiter à</span><span><input type="checkbox" data-b="onlyPart" ${o.onlyPart ? "checked" : ""}> la partie « ${esc(this.selected || "")} »</span></label>
      <p class="muted">Choisissez la partie dans la liste de gauche. La finesse de la peinture dépend du nombre de points du modèle.</p>
      <div class="actions">
        <button class="me-undo">Annuler (Ctrl+Z)</button>
        <button class="me-clear-part">Effacer la partie</button>
        <button class="me-clear-all danger">Tout effacer</button>
      </div>`;
    box.querySelectorAll("[data-m]").forEach((b) => b.addEventListener("click", () => { o.mode = b.dataset.m; this.renderControls(); }));
    box.querySelectorAll("input[type=range][data-b]").forEach((el) => el.addEventListener("input", () => { o[el.dataset.b] = +el.value; el.nextElementSibling.textContent = (+el.value).toFixed(2); }));
    box.querySelector("input[type=color]")?.addEventListener("input", (e) => (o.color = e.target.value));
    box.querySelectorAll("[data-c]").forEach((s) => s.addEventListener("click", () => { o.color = s.dataset.c; this.renderControls(); }));
    box.querySelector("[data-b=onlyPart]").addEventListener("change", (e) => (o.onlyPart = e.target.checked));
    const snapThen = (fn) => { this.undo.push(this.brush.snapshot()); fn(); this.paintDirty = true; };
    box.querySelector(".me-undo").addEventListener("click", () => { const s = this.undo.pop(); if (s) { this.brush.restore(s); this.paintDirty = true; } });
    box.querySelector(".me-clear-part").addEventListener("click", () => snapThen(() => this.brush.clear(this.selected)));
    box.querySelector(".me-clear-all").addEventListener("click", () => { if (confirm("Effacer toute la peinture du modèle ?")) snapThen(() => this.brush.clear()); });
  }

  renderControls() {
    const part = this.parts.find((p) => p.name === this.selected);
    const box = this.root.querySelector(".me-controls");
    if (this.mode === "paint") { this.renderPaintControls(box); return; }
    if (!part) { box.innerHTML = ""; return; }
    const s = currentSettings(part.material, this.overrides[part.name]);
    const slider = (key, label, min, max, step, val) =>
      `<label class="field"><span>${label}</span><input type="range" data-k="${key}" min="${min}" max="${max}" step="${step}" value="${val}"><span class="val">${(+val).toFixed(2)}</span></label>`;
    box.innerHTML = `
      <h3>${esc(part.name)}</h3>
      <label class="field wide"><span>Couleur</span><input type="color" data-k="color" value="${s.color}"></label>
      ${slider("roughness", "Rugosité", 0, 1, 0.01, s.roughness)}
      ${slider("metalness", "Métal", 0, 1, 0.01, s.metalness)}
      ${slider("emissive", "Lumineux", 0, 3, 0.01, s.emissive)}
      <h3>Texture</h3>
      <div class="me-tex">${Object.entries(TEXTURES).map(([k, t]) => `
        <figure class="${k === s.texture.type ? "sel" : ""}" data-tex="${k}" title="${esc(t.label)}" role="button" tabindex="0" aria-pressed="${k === s.texture.type}" aria-label="Texture ${esc(t.label)}">
          ${k === "aucune" ? `<div class="none">∅</div>` : `<img src="${previewURL(k)}" alt="">`}
          <figcaption>${esc(t.label.split(" (")[0])}</figcaption></figure>`).join("")}</div>
      ${s.texture.type !== "aucune" ? `
        ${slider("t.scale", "Taille (répétitions)", 0.5, 30, 0.5, s.texture.scale)}
        ${slider("t.relief", "Relief", 0, 4, 0.05, s.texture.relief)}
        ${slider("t.dirt", "Salissure des creux", 0, 1, 0.05, s.texture.dirt)}` : ""}
      <div class="actions"><button class="me-reset">Réinitialiser cette partie</button></div>`;

    const update = (k, v) => {
      const cur = this.overrides[part.name] || {};
      if (k.startsWith("t.")) cur.texture = { ...s.texture, ...(cur.texture || {}), [k.slice(2)]: v };
      else cur[k] = v;
      this.overrides[part.name] = cur;
      applyMaterials(this.object, this.overrides);
    };
    box.querySelectorAll("input[type=range]").forEach((el) => el.addEventListener("input", () => {
      el.nextElementSibling.textContent = (+el.value).toFixed(2);
      update(el.dataset.k, +el.value);
    }));
    box.querySelector("input[type=color]").addEventListener("input", (e) => { update("color", e.target.value); this.renderParts(); });
    box.querySelectorAll("figure[data-tex]").forEach((f) => f.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); f.click(); }
    }));
    box.querySelectorAll("figure[data-tex]").forEach((f) => f.addEventListener("click", () => {
      const type = f.dataset.tex;
      update("t.type", type);
      const cur = this.overrides[part.name];
      if (type !== "aucune" && TEXTURES[type].scale && !(this.overrides[part.name]?.texture?.scaleSet)) cur.texture.scale = TEXTURES[type].scale;
      applyMaterials(this.object, this.overrides);
      this.renderControls();
    }));
    box.querySelector(".me-reset").addEventListener("click", () => {
      delete this.overrides[part.name];
      applyMaterials(this.object, this.overrides);
      this.renderParts();
      this.renderControls();
    });
  }

  status(msg, error = false) {
    const el = this.root.querySelector(".me-status");
    el.textContent = msg;
    el.className = `me-status status ${error ? "error" : ""}`;
  }

  close(save) {
    this.running = false;
    this.root.hidden = true;
    this.returnFocus?.focus?.();
    this.cursor.visible = false;
    this.resolve?.(save ? { overrides: this.overrides, object: this.object, paint: this.paintDirty ? serializePaint(this.object) : null } : null);
    this.resolve = null;
  }
}
