// Page « Créer un personnage 3D », humain réaliste : ce qui ne tient pas dans un simple
// formulaire de curseurs.
// - Calques : vêtements par-dessus la tenue et accessoires (couleur, motif, matière), y compris
//   des objets .glb importés (attachés à un os, ou vêtements faits dans Blender sur le squelette).
// - Expression du visage (prêtes à l'emploi ou créées ici), formes MakeHuman importées.
// - Bibliothèque : importer motifs, accessoires, formes, expressions ; fiches de personnage.
// - Depuis une image : pipette (sans IA) ou analyse automatique des traits généraux (IA de ⚙).

import { LAYER_TYPES } from "./engine/procedural/index.js";
import { PATTERNS, FABRICS } from "./engine/procedural/wardrobe.js";
import { EXPRESSIONS, EXTRA_UNITS, morphName } from "./engine/procedural/expressions.js";
import { FACE } from "./engine/procedural/realhuman.js";
import { BONE_LABELS } from "./engine/poseClips.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const opts = (obj, cur) => Object.entries(obj).map(([k, l]) => `<option value="${esc(k)}" ${k === cur ? "selected" : ""}>${esc(l)}</option>`).join("");
const FABRIC_LABELS = Object.fromEntries(Object.entries(FABRICS).map(([k, f]) => [k, f.label]));
const HAIR_BY_LENGTH = { rase: "rase", court: "short02", carre: "bob01", long: "long01", queue: "ponytail01", tresse: "braid01", afro: "afro01" };

/**
 * ctx : { box, options(), set(key, value, rebuild=true), rebuild(), render(), status(msg, err),
 *         model(), api(path, opts), fields() }
 */
export function initExtras(ctx) {
  const lib = { patterns: [], accessories: [], targets: [], expressions: [], presets: [] };
  let editingExpr = null;

  async function loadLibrary() {
    for (const k of Object.keys(lib)) lib[k] = await ctx.api(`/library/${k}`).catch(() => []);
    // motifs importés : proposés aussi pour le haut et le bas
    for (const f of ctx.fields()) {
      if (f.key === "topPattern" || f.key === "bottomPattern") f.options = { ...PATTERNS, ...patternLib() };
    }
  }
  const patternLib = () => Object.fromEntries(lib.patterns.map((i) => [`img:${i.file}`, `Importé : ${i.name}`]));

  // ---------------------------------------------------------------- rendu
  function render() {
    const o = ctx.options();
    if (ctx.kind() !== "realiste") { ctx.box.innerHTML = ""; return; }
    const layers = o.layers || [];
    const exprs = { aucune: "Neutre", ...Object.fromEntries(Object.entries(EXPRESSIONS).map(([k, v]) => [k, v.label])), ...Object.fromEntries(Object.entries(o.customExpressions || {}).map(([k, v]) => [k, `${v.label || k} (perso)`])) };
    ctx.box.innerHTML = `
      <fieldset><legend>Calques : vêtements par-dessus et accessoires</legend>
        <p class="muted">Du plus près du corps au plus extérieur. Chaque calque a sa couleur, son motif et sa matière.</p>
        <ol class="layer-list">${layers.map(layerHtml).join("")}</ol>
        <div class="row">
          <label class="grow">Ajouter <select id="x-add-type">${opts(Object.fromEntries(Object.entries(LAYER_TYPES).map(([k, t]) => [k, t.label])))}</select></label>
          <button type="button" id="x-add">+ Ajouter le calque</button>
        </div>
      </fieldset>
      <fieldset><legend>Expression du visage</legend>
        <div class="field wide"><label for="x-expr">Expression</label><select id="x-expr">${opts(exprs, o.expression)}</select></div>
        <div class="field"><label for="x-expr-amt">Intensité</label><input type="range" id="x-expr-amt" min="0" max="1" step="0.05" value="${esc(o.expressionAmount)}"><output class="val">${esc(o.expressionAmount)}</output></div>
        <p class="muted">Toutes les expressions sont dans le modèle : choisissez-les ensuite dans les scènes ou animez-les (page « Poses et animations »).</p>
        <details ${editingExpr ? "open" : ""}><summary>Créer ou modifier une expression</summary>${exprEditorHtml(o)}</details>
      </fieldset>
      <fieldset><legend>Formes importées (MakeHuman .target)</legend>
        ${lib.targets.length ? lib.targets.map((t) => { const v = o.customTargets?.[t.id] ?? 0; return `<div class="field"><label for="x-t-${esc(t.id)}">${esc(t.name)}</label><input type="range" id="x-t-${esc(t.id)}" data-target="${esc(t.id)}" min="0" max="1" step="0.05" value="${esc(v)}"><output class="val">${esc(v)}</output></div>`; }).join("") : `<p class="muted">Aucune. Importez des formes MakeHuman (.target) ci-dessous : nez, muscles, oreilles d'elfe…</p>`}
      </fieldset>
      <fieldset><legend>Importer dans la bibliothèque</legend>
        <p class="muted">Ces éléments servent ensuite à tous vos personnages.</p>
        <div class="import-grid">
          <label class="btn">Motif de tissu (image)<input type="file" accept="image/png,image/jpeg,image/webp" data-import="patterns" hidden></label>
          <label class="btn">Accessoire ou vêtement (.glb)<input type="file" accept=".glb" data-import="accessories" hidden></label>
          <label class="btn">Forme MakeHuman (.target)<input type="file" accept=".target" data-import="targets" hidden></label>
          <label class="btn">Expressions (.json)<input type="file" accept=".json,application/json" data-import="expressions" hidden></label>
        </div>
        ${libListHtml()}
      </fieldset>
      <fieldset><legend>Fiche du personnage</legend>
        <div class="row">
          <button type="button" id="x-preset-save">Enregistrer la fiche</button>
          <button type="button" id="x-preset-dl">Télécharger (.json)</button>
          <label class="btn">Ouvrir un fichier<input type="file" accept=".json,application/json" id="x-preset-file" hidden></label>
        </div>
        ${lib.presets.length ? `<div class="row"><label class="grow">Fiches enregistrées <select id="x-preset-pick">${lib.presets.map((p) => `<option value="${esc(p.file)}">${esc(p.name)}</option>`).join("")}</select></label><button type="button" id="x-preset-load">Charger</button></div>` : ""}
      </fieldset>
      <fieldset><legend>Depuis une image</legend>
        <p class="muted">Une illustration de votre personnage préremplit couleurs, coiffure et tenue (traits généraux seulement : pas de visage, ni de personne réelle).</p>
        <label class="btn">Choisir une image<input type="file" accept="image/png,image/jpeg,image/webp" id="x-img-file" hidden></label>
        <div id="x-img-box" hidden>
          <canvas id="x-img" role="img" aria-label="Image de référence (cliquez pour prélever une couleur)"></canvas>
          <div class="seg pipettes" role="group" aria-label="Pipette : choisissez ce que le prochain clic sur l'image règle">
            ${[["skin", "Peau"], ["hair", "Cheveux"], ["eyes", "Yeux"], ["top", "Haut"], ["topColor2", "2ᵉ couleur du haut"], ["bottom", "Bas"], ["shoes", "Chaussures"], ["tint", "Teinte tenue"]].map(([k, l]) => `<button type="button" data-pick="${k}" aria-pressed="false">${l}</button>`).join("")}
          </div>
          <button type="button" id="x-img-ai">Analyse automatique (IA)</button>
        </div>
      </fieldset>`;
    bind();
  }

  function layerHtml(L, i) {
    const T = LAYER_TYPES[L.type] || {};
    const id = (k) => `x-l${i}-${k}`;
    const isImport = L.type === "import";
    const pats = { ...PATTERNS, ...patternLib() };
    return `<li class="layer" data-i="${i}">
      <div class="row"><b>${i + 1}. ${esc(T.label || L.type)}</b><span class="spacer"></span>
        <button type="button" data-move="-1" aria-label="Monter le calque ${i + 1}" ${i ? "" : "disabled"}>↑</button>
        <button type="button" data-move="1" aria-label="Descendre le calque ${i + 1}">↓</button>
        <button type="button" data-del aria-label="Retirer le calque ${i + 1}">✕</button></div>
      ${isImport ? `
        <div class="field wide"><label for="${id("file")}">Objet</label><select id="${id("file")}" data-k="file">${lib.accessories.length ? lib.accessories.map((a) => `<option value="${esc(a.file)}" ${a.file === L.file ? "selected" : ""}>${esc(a.name)}</option>`).join("") : `<option value="">(importez un .glb ci-dessous)</option>`}</select></div>
        <div class="field wide"><label for="${id("bone")}">Attaché à</label><select id="${id("bone")}" data-k="bone">${opts(BONE_LABELS, L.bone || "Tete")}</select></div>
        ${[["px", "Position X", -0.5, 0.5, 0.005, "m"], ["py", "Position Y", -0.5, 0.5, 0.005, "m"], ["pz", "Position Z", -0.5, 0.5, 0.005, "m"], ["rx", "Rotation X", -180, 180, 1, "°"], ["ry", "Rotation Y", -180, 180, 1, "°"], ["rz", "Rotation Z", -180, 180, 1, "°"], ["scale", "Échelle", 0.05, 5, 0.05, ""]].map(([k, l, mn, mx, st, u]) => `<div class="field"><label for="${id(k)}">${l}</label><input type="range" id="${id(k)}" data-k="${k}" min="${mn}" max="${mx}" step="${st}" value="${esc(L[k] ?? (k === "scale" ? 1 : 0))}"><output class="val">${esc(L[k] ?? (k === "scale" ? 1 : 0))}${u ? " " + u : ""}</output></div>`).join("")}
        <div class="field wide"><span></span><label><input type="checkbox" data-k="recolor" ${L.recolor ? "checked" : ""}> Recolorer avec la couleur ci-dessous</label></div>
        <div class="field wide"><label for="${id("color")}">Couleur</label><input type="color" id="${id("color")}" data-k="color" value="${esc(L.color || "#ffffff")}"></div>
        <p class="muted">Un vêtement fait dans Blender sur le squelette exporté par Argla suit le corps tout seul ; sinon l'objet est fixé à l'os choisi.</p>` : `
        <div class="field wide"><label for="${id("color")}">Couleur</label><input type="color" id="${id("color")}" data-k="color" value="${esc(L.color || T.color || "#808080")}"></div>
        <div class="field wide"><label for="${id("pattern")}">Motif</label><select id="${id("pattern")}" data-k="pattern">${opts(pats, L.pattern || T.pattern || "uni")}</select></div>
        <div class="field wide"><label for="${id("color2")}">2ᵉ couleur</label><input type="color" id="${id("color2")}" data-k="color2" value="${esc(L.color2 || T.color2 || "#ffffff")}"></div>
        <div class="field wide"><label for="${id("fabric")}">Matière</label><select id="${id("fabric")}" data-k="fabric">${opts(FABRIC_LABELS, L.fabric || T.fabric)}</select></div>`}
    </li>`;
  }

  function exprEditorHtml(o) {
    const cur = editingExpr ? (o.customExpressions?.[editingExpr]?.units || {}) : {};
    const units = [
      ...FACE.map(([key, label]) => ({ key, label, min: -1, max: 1 })),
      ...EXTRA_UNITS,
      ...lib.targets.map((t) => ({ key: `t:${t.id}`, label: `Forme : ${t.name}`, min: 0, max: 1 })),
    ];
    const customs = Object.keys(o.customExpressions || {});
    return `
      <div class="row"><label class="grow">Partir de <select id="x-ed-base"><option value="">(neutre)</option>${opts({ ...Object.fromEntries(Object.entries(EXPRESSIONS).map(([k, v]) => [k, v.label])), ...Object.fromEntries(customs.map((k) => [k, `${o.customExpressions[k].label || k} (perso)`])) }, editingExpr || "")}</select></label>
        <button type="button" id="x-ed-new">Nouvelle</button></div>
      ${editingExpr ? `
        <div class="field wide"><label for="x-ed-name">Nom</label><input id="x-ed-name" value="${esc(o.customExpressions?.[editingExpr]?.label || editingExpr)}"></div>
        ${units.map((u) => { const v = cur[u.key] ?? 0; return `<div class="field"><label for="x-u-${esc(u.key)}">${esc(u.label)}</label><input type="range" id="x-u-${esc(u.key)}" data-unit="${esc(u.key)}" min="${u.min}" max="${u.max}" step="0.05" value="${esc(v)}"><output class="val">${esc(v)}</output></div>`; }).join("")}
        <div class="row"><button type="button" id="x-ed-lib">Enregistrer dans la bibliothèque</button><button type="button" id="x-ed-del">Supprimer cette expression</button></div>`
        : `<p class="muted">Choisissez une expression de départ ou « Nouvelle » : les curseurs du visage et des paupières se règlent ensuite, avec aperçu.</p>`}
      ${lib.expressions.length ? `<div class="row"><label class="grow">Depuis la bibliothèque <select id="x-ed-pick">${lib.expressions.map((e) => `<option value="${esc(e.file)}">${esc(e.name)}</option>`).join("")}</select></label><button type="button" id="x-ed-load">Ajouter</button></div>` : ""}`;
  }

  function libListHtml() {
    const rows = [["patterns", "Motifs"], ["accessories", "Accessoires"], ["targets", "Formes"], ["expressions", "Expressions"], ["presets", "Fiches"]]
      .filter(([k]) => lib[k].length)
      .map(([k, l]) => `<li>${l} : ${lib[k].map((i) => `<span class="chip">${esc(i.name)} <button type="button" data-libdel="${k}/${esc(i.id)}" aria-label="Supprimer ${esc(i.name)} de la bibliothèque">✕</button></span>`).join(" ")}</li>`);
    return rows.length ? `<ul class="lib-items">${rows.join("")}</ul>` : "";
  }

  // ---------------------------------------------------------------- actions
  function setLayers(layers, rebuild = true) { ctx.set("layers", layers, rebuild); render(); }

  function bind() {
    const o = ctx.options();
    const box = ctx.box;
    box.querySelector("#x-add")?.addEventListener("click", () => {
      const type = box.querySelector("#x-add-type").value, T = LAYER_TYPES[type];
      const L = { type, color: T.color, fabric: T.fabric };
      if (T.pattern) L.pattern = T.pattern;
      if (T.color2) L.color2 = T.color2;
      if (type === "import") Object.assign(L, { file: lib.accessories[0]?.file || "", bone: "Tete", py: 0.1, scale: 1 });
      setLayers([...(o.layers || []), L]);
      ctx.status(`Calque « ${T.label} » ajouté.`);
    });
    box.querySelectorAll(".layer").forEach((li) => {
      const i = +li.dataset.i;
      li.querySelector("[data-del]").addEventListener("click", () => setLayers((o.layers || []).filter((_, j) => j !== i)));
      li.querySelectorAll("[data-move]").forEach((b) => b.addEventListener("click", () => {
        const L = [...(o.layers || [])], j = i + +b.dataset.move;
        if (j < 0 || j >= L.length) return;
        [L[i], L[j]] = [L[j], L[i]];
        setLayers(L);
      }));
      li.querySelectorAll("[data-k]").forEach((el) => el.addEventListener(el.type === "range" ? "input" : "change", () => {
        const L = (o.layers || []).map((x) => ({ ...x }));
        L[i][el.dataset.k] = el.type === "checkbox" ? el.checked : el.type === "range" ? +el.value : el.value;
        if (el.type === "range") el.nextElementSibling.textContent = el.value;
        ctx.set("layers", L);
      }));
    });
    // expression
    box.querySelector("#x-expr")?.addEventListener("change", (e) => { ctx.set("expression", e.target.value, false); preview(); });
    box.querySelector("#x-expr-amt")?.addEventListener("input", (e) => { ctx.set("expressionAmount", +e.target.value, false); e.target.nextElementSibling.textContent = e.target.value; preview(); });
    box.querySelector("#x-ed-new")?.addEventListener("click", () => startExpr(null));
    box.querySelector("#x-ed-base")?.addEventListener("change", (e) => startExpr(e.target.value || null));
    box.querySelector("#x-ed-name")?.addEventListener("change", (e) => {
      const ce = { ...(o.customExpressions || {}) };
      ce[editingExpr] = { ...ce[editingExpr], label: e.target.value.trim() || editingExpr };
      ctx.set("customExpressions", ce, false);
    });
    box.querySelectorAll("[data-unit]").forEach((el) => el.addEventListener("input", () => {
      el.nextElementSibling.textContent = el.value;
      const ce = { ...(o.customExpressions || {}) };
      const units = { ...(ce[editingExpr]?.units || {}) };
      if (+el.value) units[el.dataset.unit] = +el.value; else delete units[el.dataset.unit];
      ce[editingExpr] = { ...ce[editingExpr], units };
      ctx.set("customExpressions", ce, false);
      ctx.set("expression", editingExpr, false);
      ctx.rebuild(500);
    }));
    box.querySelector("#x-ed-del")?.addEventListener("click", () => {
      const ce = { ...(o.customExpressions || {}) };
      delete ce[editingExpr];
      if (o.expression === editingExpr) ctx.set("expression", "aucune", false);
      editingExpr = null;
      ctx.set("customExpressions", ce);
      render();
    });
    box.querySelector("#x-ed-lib")?.addEventListener("click", async () => {
      const e = o.customExpressions[editingExpr];
      await addToLibrary("expressions", e.label || editingExpr, new Blob([JSON.stringify({ [editingExpr]: e })], { type: "application/json" }), ".json");
    });
    box.querySelector("#x-ed-load")?.addEventListener("click", async () => {
      const data = await (await fetch(`/files/${box.querySelector("#x-ed-pick").value}`)).json();
      mergeExpressions(data);
    });
    // formes importées
    box.querySelectorAll("[data-target]").forEach((el) => el.addEventListener("input", () => {
      el.nextElementSibling.textContent = el.value;
      ctx.set("customTargets", { ...(o.customTargets || {}), [el.dataset.target]: +el.value });
    }));
    // imports
    box.querySelectorAll("[data-import]").forEach((el) => el.addEventListener("change", async () => {
      const f = el.files[0];
      if (!f) return;
      const kind = el.dataset.import;
      if (kind === "expressions") {
        try { mergeExpressions(JSON.parse(await f.text())); } catch { ctx.status("Fichier d'expressions illisible (JSON attendu).", true); return; }
      }
      await addToLibrary(kind, f.name.replace(/\.[^.]+$/, ""), f, `.${f.name.split(".").pop().toLowerCase()}`);
    }));
    box.querySelectorAll("[data-libdel]").forEach((b) => b.addEventListener("click", async () => {
      const [kind, id] = b.dataset.libdel.split("/");
      if (!confirm("Supprimer cet élément de la bibliothèque ?")) return;
      await ctx.api(`/library/${kind}/${encodeURIComponent(id)}`, { method: "DELETE" });
      await loadLibrary(); ctx.render(); render();
      ctx.status("Élément supprimé de la bibliothèque.");
    }));
    // fiches
    box.querySelector("#x-preset-save")?.addEventListener("click", async () => {
      const name = prompt("Nom de la fiche :", ctx.name() || "Personnage");
      if (!name) return;
      await addToLibrary("presets", name, new Blob([JSON.stringify({ kind: "realiste", options: ctx.options() })], { type: "application/json" }), ".json");
    });
    box.querySelector("#x-preset-dl")?.addEventListener("click", () => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([JSON.stringify({ kind: "realiste", options: ctx.options() }, null, 2)], { type: "application/json" }));
      a.download = `${(ctx.name() || "personnage").replace(/[^\w-]+/g, "_")}.argla-personnage.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    });
    box.querySelector("#x-preset-file")?.addEventListener("change", async (e) => {
      try { applyPreset(JSON.parse(await e.target.files[0].text())); } catch { ctx.status("Fiche illisible (JSON attendu).", true); }
    });
    box.querySelector("#x-preset-load")?.addEventListener("click", async () => applyPreset(await (await fetch(`/files/${box.querySelector("#x-preset-pick").value}`)).json()));
    // image
    box.querySelector("#x-img-file")?.addEventListener("change", (e) => loadImage(e.target.files[0]));
    box.querySelectorAll("[data-pick]").forEach((b) => b.addEventListener("click", () => {
      box.querySelectorAll("[data-pick]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      ctx.status(`Cliquez sur l'image à l'endroit de : ${b.textContent}.`);
    }));
    box.querySelector("#x-img")?.addEventListener("click", pick);
    box.querySelector("#x-img-ai")?.addEventListener("click", analyze);
    if (refImage) drawRef();
  }

  function startExpr(base) {
    const o = ctx.options();
    const ce = { ...(o.customExpressions || {}) };
    if (base && ce[base]) editingExpr = base;
    else {
      let k = "perso", n = 1;
      while (ce[`${k}${n}`]) n++;
      editingExpr = `${k}${n}`;
      ce[editingExpr] = { label: base ? `${EXPRESSIONS[base].label} (perso)` : `Expression ${n}`, units: base ? { ...EXPRESSIONS[base].units } : {} };
      ctx.set("customExpressions", ce, false);
    }
    ctx.set("expression", editingExpr, false);
    ctx.set("expressionAmount", 1, false);
    ctx.rebuild(0);
    render();
  }

  function mergeExpressions(data) {
    const o = ctx.options();
    const ce = { ...(o.customExpressions || {}) };
    let n = 0;
    for (const [k, v] of Object.entries(data || {})) {
      if (!v || typeof v !== "object") continue;
      const units = Object.fromEntries(Object.entries(v.units || v).filter(([, x]) => typeof x === "number").map(([u, x]) => [u, Math.max(-1, Math.min(1, x))]));
      ce[k.replace(/[^\w-]/g, "_").slice(0, 40)] = { label: String(v.label || k).slice(0, 60), units };
      n++;
    }
    ctx.set("customExpressions", ce);
    render();
    ctx.status(`${n} expression(s) ajoutée(s) au personnage.`);
  }

  function applyPreset(data) {
    if (!data || data.kind !== "realiste" || typeof data.options !== "object") { ctx.status("Cette fiche n'est pas un humain réaliste d'Argla.", true); return; }
    ctx.load(data.options);
    ctx.status("Fiche chargée.");
  }

  async function addToLibrary(kind, name, blob, ext) {
    try {
      ctx.status("Import…");
      const res = await fetch(`/api/library/${kind}?name=${encodeURIComponent(name)}&ext=${encodeURIComponent(ext)}`, { method: "POST", body: blob });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || res.statusText);
      const item = await res.json();
      await loadLibrary();
      ctx.render();
      render();
      ctx.status(`« ${item.name} » ajouté à la bibliothèque.`);
      return item;
    } catch (err) { ctx.status(err.message, true); return null; }
  }

  /** Aperçu immédiat de l'expression (sans reconstruire : les formes sont déjà dans le modèle). */
  function preview() {
    const o = ctx.options(), want = morphName(o.expression);
    ctx.model()?.traverse((m) => {
      if (!m.morphTargetDictionary) return;
      for (const [k, i] of Object.entries(m.morphTargetDictionary)) if (k.startsWith("expr_")) m.morphTargetInfluences[i] = k === want ? +o.expressionAmount : 0;
    });
  }

  // ---------------------------------------------------------------- image de référence
  let refImage = null;
  function loadImage(file) {
    if (!file) return;
    const im = new Image();
    im.onload = () => { refImage = im; refImage.file = file; ctx.box.querySelector("#x-img-box").hidden = false; drawRef(); ctx.status("Image chargée : choisissez une pipette puis cliquez sur l'image, ou lancez l'analyse automatique."); };
    im.src = URL.createObjectURL(file);
  }
  function drawRef() {
    const c = ctx.box.querySelector("#x-img");
    if (!c || !refImage) return;
    ctx.box.querySelector("#x-img-box").hidden = false;
    const w = Math.min(340, refImage.width), h = Math.round(refImage.height * (w / refImage.width));
    c.width = w; c.height = h;
    c.getContext("2d").drawImage(refImage, 0, 0, w, h);
  }
  function pick(e) {
    const which = ctx.box.querySelector("[data-pick][aria-pressed=true]")?.dataset.pick;
    if (!which) { ctx.status("Choisissez d'abord ce que la pipette règle (Peau, Cheveux…).", true); return; }
    const c = e.currentTarget, r = c.getBoundingClientRect();
    const x = Math.round((e.clientX - r.left) * (c.width / r.width)), y = Math.round((e.clientY - r.top) * (c.height / r.height));
    const d = c.getContext("2d").getImageData(Math.max(0, x - 3), Math.max(0, y - 3), 7, 7).data;
    let rr = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { rr += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    const hex = `#${[rr, g, b].map((v) => Math.round(v / n).toString(16).padStart(2, "0")).join("")}`;
    const patch = { [which]: hex };
    if (which === "skin") patch.skinMode = "teinte";
    if (which === "topColor2" && ctx.options().topPattern === "uni") patch.topPattern = "rayures";
    ctx.load({ ...ctx.options(), ...patch });
    ctx.status(`${which} : ${hex}`);
  }
  async function analyze() {
    if (!refImage) return;
    ctx.status("Analyse de l'image…");
    try {
      const res = await fetch("/api/analyze-character", { method: "POST", body: refImage.file });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || res.statusText);
      applyTraits(await res.json());
    } catch (err) { ctx.status(err.message, true); }
  }
  /** Traits généraux (voir imagegen.sanitize_traits) -> réglages du personnage. */
  function applyTraits(t) {
    const o = { ...ctx.options() };
    for (const k of ["gender", "age", "muscle", "weight", "height", "hair", "eyes"]) if (t[k] !== undefined) o[k] = t[k];
    if (t.skin) { o.skin = t.skin; o.skinMode = "teinte"; }
    if (t.hairLength) o.hairStyle = HAIR_BY_LENGTH[t.hairLength] || o.hairStyle;
    const layers = [];
    const top = t.top || {}, bottom = t.bottom || {};
    o.outfit = top.type === "robe" || bottom.type === "robe" ? "robe" : bottom.type === "jupe" ? "jupe" : "tenue";
    if (top.color) o.top = top.color;
    if (top.color2) o.topColor2 = top.color2;
    if (["rayures", "carreaux", "pois"].includes(top.pattern)) o.topPattern = top.pattern;
    if (top.type === "pull") o.topFabric = "laine";
    if (bottom.color) o.bottom = bottom.color;
    o.bottomFabric = bottom.type === "jean" ? "jean" : o.bottomFabric;
    if (t.shoes?.color) o.shoes = t.shoes.color;
    const addL = (type, color) => { const T = LAYER_TYPES[type]; if (T && !layers.some((l) => l.type === type)) layers.push({ type, color: color || T.color, fabric: T.fabric, ...(T.pattern ? { pattern: T.pattern } : {}) }); };
    if (["veste", "gilet", "manteau"].includes(top.type)) addL(top.type, top.color);
    if (top.type === "armure") addL("plastron");
    if (t.shoes?.type === "bottes") addL("bottes", t.shoes.color);
    for (const a of t.accessories || []) addL(a);
    o.layers = layers;
    ctx.load(o);
    ctx.status("Image analysée : réglages préremplis, à ajuster.");
  }

  loadLibrary().then(() => { ctx.render(); render(); });
  return { render, preview, reloadLibrary: loadLibrary };
}
