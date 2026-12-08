// Argla — interface du coffre : graphe, galerie, chronologie, projets, inspecteur.

const TYPES = {
  personnage: { label: "Personnages", icon: "☺" },
  lieu: { label: "Lieux", icon: "⛰" },
  objet: { label: "Objets", icon: "◆" },
  scene: { label: "Scènes", icon: "▣" },
  passage: { label: "Passages", icon: "¶" },
  projet: { label: "Projets", icon: "★" },
};
const FIELDS = {
  personnage: [["appearance", "Apparence", 4], ["visual_prompt", "Prompt visuel (EN)", 3], ["aliases", "Alias", 1, "list"], ["traits", "Traits", 1, "list"]],
  lieu: [["description", "Description", 4], ["visual_prompt", "Prompt visuel (EN)", 3]],
  objet: [["description", "Description", 3], ["visual_prompt", "Prompt visuel (EN)", 3]],
  scene: [["summary", "Résumé", 3], ["visual_prompt", "Composition (EN)", 3], ["camera", "Cadrage", 1], ["mood", "Ambiance", 1], ["lighting", "Lumière", 1], ["time_of_day", "Moment de la journée", 1], ["chapter", "Chapitre", 1], ["order", "Ordre", 1, "number"]],
  passage: [["text", "Texte", 10]],
  projet: [["description", "Description", 3]],
};
const GENERATABLE = new Set(["personnage", "lieu", "objet", "scene"]);

const state = { graph: { nodes: [], links: [] }, hidden: new Set(["passage"]), query: "", selected: null, view: "graph" };
const $ = (s) => document.querySelector(s);
const color = (t) => getComputedStyle(document.documentElement).getPropertyValue(`--${t}`).trim();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const imgUrl = (p) => (p ? `/vault/${p}` : null);

async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    headers: { "Content-Type": "application/json" },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || res.statusText);
  }
  return res.json();
}

// --------------------------------------------------------------- données
function visibleNodes() {
  const q = state.query.toLowerCase();
  return state.graph.nodes.filter((n) => !state.hidden.has(n.type) && (!q || n.name.toLowerCase().includes(q) || (n.tags || []).join(" ").toLowerCase().includes(q)));
}

async function refresh() {
  state.graph = await api("/graph");
  renderFilters();
  renderView();
}

// --------------------------------------------------------------- filtres
function renderFilters() {
  const counts = {};
  state.graph.nodes.forEach((n) => (counts[n.type] = (counts[n.type] || 0) + 1));
  $("#filters").innerHTML = Object.entries(TYPES)
    .map(([t, m]) => `<span class="chip ${state.hidden.has(t) ? "off" : ""}" data-type="${t}"><span class="dot" style="background:${color(t)}"></span>${m.label} <span class="muted">${counts[t] || 0}</span></span>`)
    .join("");
  $("#counts").textContent = `${state.graph.nodes.length} éléments · ${state.graph.links.length} liens`;
  document.querySelectorAll("#filters .chip").forEach((c) =>
    c.addEventListener("click", () => {
      const t = c.dataset.type;
      state.hidden.has(t) ? state.hidden.delete(t) : state.hidden.add(t);
      renderFilters();
      renderView();
    })
  );
}

// --------------------------------------------------------------- vues
let fg = null;
const imgCache = {};
function nodeImage(src) {
  if (!src) return null;
  if (!imgCache[src]) {
    imgCache[src] = new Image();
    imgCache[src].src = imgUrl(src);
  }
  return imgCache[src].complete && imgCache[src].naturalWidth ? imgCache[src] : null;
}

function renderGraph() {
  const nodes = visibleNodes().map((n) => ({ ...n }));
  const ids = new Set(nodes.map((n) => n.id));
  const links = state.graph.links.filter((l) => ids.has(l.source.id || l.source) && ids.has(l.target.id || l.target)).map((l) => ({ source: l.source.id || l.source, target: l.target.id || l.target, label: l.label }));
  const deg = {};
  links.forEach((l) => { deg[l.source] = (deg[l.source] || 0) + 1; deg[l.target] = (deg[l.target] || 0) + 1; });
  const el = $("#graph");
  if (!fg) {
    fg = ForceGraph()(el)
      .backgroundColor(getComputedStyle(document.body).backgroundColor)
      .nodeId("id")
      .linkColor(() => "rgba(160,160,180,0.25)")
      .linkDirectionalParticles(0)
      .nodeLabel((n) => `${TYPES[n.type].label.slice(0, -1)} · ${esc(n.name)}`)
      .linkLabel((l) => esc(l.label))
      .onNodeClick((n) => select(n.id))
      .nodeCanvasObject((n, ctx, scale) => {
        const r = 5 + Math.sqrt(n._deg || 0) * 2.5 + (n.type === "scene" ? 2 : 0);
        const img = nodeImage(n.image);
        ctx.save();
        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
        ctx.fillStyle = color(n.type);
        ctx.fill();
        if (img) {
          ctx.clip();
          ctx.drawImage(img, n.x - r, n.y - r, r * 2, r * 2);
        }
        ctx.restore();
        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
        ctx.lineWidth = (n.id === state.selected ? 3 : 1.5) / scale;
        ctx.strokeStyle = n.id === state.selected ? "#fff" : color(n.type);
        ctx.stroke();
        if (scale > 0.9 || n.id === state.selected) {
          ctx.font = `${11 / scale}px system-ui`;
          ctx.textAlign = "center";
          ctx.fillStyle = "rgba(230,228,239,0.9)";
          ctx.fillText(n.name, n.x, n.y + r + 11 / scale);
        }
      })
      .nodePointerAreaPaint((n, c, ctx) => {
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.arc(n.x, n.y, 10, 0, 2 * Math.PI);
        ctx.fill();
      });
    let fitted = false;
    fg.cooldownTicks(120).onEngineStop(() => { if (!fitted) { fitted = true; fg.zoomToFit(400, 60); } });
    new ResizeObserver(() => fg.width(el.clientWidth).height(el.clientHeight)).observe(el);
    setInterval(() => fg && fg.nodeRelSize(fg.nodeRelSize()), 1000); // redessine quand les vignettes chargent
  }
  nodes.forEach((n) => (n._deg = deg[n.id] || 0));
  fg.graphData({ nodes, links });
}

function tile(n) {
  const img = imgUrl(n.image);
  return `<div class="tile ${n.id === state.selected ? "selected" : ""}" data-id="${esc(n.id)}">
    <div class="thumb" style="${img ? `background-image:url('${img}')` : ""}">${img ? "" : TYPES[n.type].icon}</div>
    <div class="label"><span class="dot" style="background:${color(n.type)}"></span>${esc(n.name)}</div></div>`;
}

function renderGallery() {
  const groups = {};
  visibleNodes().forEach((n) => (groups[n.type] ||= []).push(n));
  $("#gallery").outerHTML = `<div id="gallery">${Object.entries(groups)
    .map(([t, ns]) => `<h3>${TYPES[t].label}</h3><div class="grid" style="margin-bottom:20px">${ns.map(tile).join("")}</div>`)
    .join("") || '<p class="muted">Rien pour l\'instant : collez un passage à gauche.</p>'}</div>`;
}

function renderTimeline() {
  const scenes = visibleNodes().filter((n) => n.type === "scene").sort((a, b) => (a.order || 0) - (b.order || 0));
  const chapters = {};
  scenes.forEach((s) => (chapters[[s.book, s.chapter].filter(Boolean).join(" — ") || "Sans chapitre"] ||= []).push(s));
  const nodesById = Object.fromEntries(state.graph.nodes.map((n) => [n.id, n]));
  $("#timeline").innerHTML = Object.entries(chapters)
    .map(([ch, ss]) => `<div class="chapter"><h4>${esc(ch)}</h4><div class="moments">${ss
      .map((s) => {
        const who = state.graph.links.filter((l) => (l.source.id || l.source) === s.id && nodesById[l.target.id || l.target]?.type === "personnage").map((l) => nodesById[l.target.id || l.target].name);
        return `<div class="moment" data-id="${esc(s.id)}"><div class="thumb" style="${s.image ? `background-image:url('${imgUrl(s.image)}')` : ""}"></div>
          <div class="body"><b>${s.order ?? ""}. ${esc(s.name)}</b>${esc(who.join(", "))}</div></div>`;
      })
      .join("")}</div></div>`)
    .join("") || '<p class="muted">Aucune scène.</p>';
}

async function renderProjects() {
  const projects = await api("/notes?type=projet");
  const byId = Object.fromEntries(state.graph.nodes.map((n) => [n.id, n]));
  $("#projects").innerHTML = projects
    .map((p) => `<div class="project"><h4 data-id="${esc(p.id)}" class="tile-link">★ ${esc(p.name)}</h4>
      <p class="muted">${esc(p.data.description || "")}</p>
      <div class="grid">${(p.data.items || []).map((i) => byId[i]).filter(Boolean).map(tile).join("") || '<span class="muted">Vide — ajoutez des éléments depuis l\'inspecteur.</span>'}</div></div>`)
    .join("") || '<p class="muted">Aucun projet.</p>';
  document.querySelectorAll("#projects h4").forEach((h) => h.addEventListener("click", () => select(h.dataset.id)));
}

function renderView() {
  ({ graph: renderGraph, gallery: renderGallery, timeline: renderTimeline, projects: renderProjects, compose: renderCompose })[state.view]();
}

// ------------------------------------------------------------ inspecteur
async function select(id) {
  state.selected = id;
  if (state.view !== "graph" && state.view !== "compose") renderView();
  const n = await api(`/notes/${encodeURIComponent(id)}`);
  const byId = Object.fromEntries(state.graph.nodes.map((x) => [x.id, x]));
  const inferred = new Set(n.data.inferred || []);
  const related = state.graph.links
    .filter((l) => (l.source.id || l.source) === id || (l.target.id || l.target) === id)
    .map((l) => ((l.source.id || l.source) === id ? l.target.id || l.target : l.source.id || l.source))
    .filter((x, i, a) => byId[x] && a.indexOf(x) === i);
  const projects = state.graph.nodes.filter((x) => x.type === "projet" && x.id !== id);

  const fields = (FIELDS[n.type] || [])
    .map(([key, label, rows, kind]) => {
      let v = n.data[key] ?? "";
      if (kind === "list") v = (v || []).join(", ");
      const tag = inferred.has(key) ? '<span class="inferred">déduit — à vérifier</span>' : "";
      const input = rows > 1 ? `<textarea data-key="${key}" data-kind="${kind || ""}" rows="${rows}">${esc(v)}</textarea>` : `<input data-key="${key}" data-kind="${kind || ""}" value="${esc(v)}">`;
      return `<div class="field"><label>${label}${tag}</label>${input}</div>`;
    })
    .join("");

  const images = n.images || [];
  $("#inspector").className = "";
  $("#inspector").innerHTML = `
    <div class="insp-head"><span class="badge" style="background:${color(n.type)}">${TYPES[n.type].label.slice(0, -1)}</span>
      <input id="i-name" value="${esc(n.name)}"><button id="close-insp" title="Fermer">✕</button></div>
    ${images.length ? `<img class="hero" src="${imgUrl(images[0])}" alt="">` : ""}
    ${images.length > 1 ? `<div class="images">${images.map((p, i) => `<img src="${imgUrl(p)}" data-idx="${i}" class="${i === 0 ? "main" : ""}" title="Clic : agrandir · Double-clic : image principale">`).join("")}</div>` : ""}
    ${GENERATABLE.has(n.type) ? `<div class="card">
      <input id="i-extra" placeholder="Précision pour cette image (optionnel)">
      <div class="row"><button id="i-generate" class="primary" style="flex:1">${images.length ? "Nouvelle variante" : "Générer l'image"}</button></div>
      <div id="i-gen-status" class="status"></div>
      <details><summary>Prompt envoyé${n.references.length ? ` · ${n.references.length} image(s) de référence` : ""}</summary><pre>${esc(n.prompt_preview)}</pre></details>
    </div>` : ""}
    ${n.type === "scene" ? `<button id="i-compose" class="primary" style="width:100%;margin-bottom:10px">Composer cette scène</button>` : ""}
    ${n.type === "personnage" || n.type === "objet" ? `<div class="card"><h3>Sprites détourés</h3>
      ${(n.data.sprites || []).length ? `<div class="sprites">${n.data.sprites.map((s) => `<figure><img src="${imgUrl(s.path)}" alt=""><figcaption>${esc(s.expression)} · ${esc(s.pose)}</figcaption></figure>`).join("")}</div>` : '<span class="muted">Aucun sprite : générez-en un pour l&#39;utiliser dans les compositions.</span>'}
      ${n.type === "personnage" ? `<div class="row"><input id="s-expr" placeholder="Expression (neutre)"><input id="s-pose" placeholder="Pose (debout)"></div>` : ""}
      <button id="s-gen">Générer un sprite</button><div id="s-status" class="status"></div></div>` : ""}
    ${related.length ? `<h3>Liens</h3><div class="links">${related.map((r) => `<span class="chip" data-id="${esc(r)}"><span class="dot" style="background:${color(byId[r].type)}"></span>${esc(byId[r].name)}</span>`).join("")}</div>` : ""}
    ${fields}
    <div class="field"><label>Tags</label><input id="i-tags" value="${esc((n.tags || []).join(", "))}" placeholder="héros, acte 1, …"></div>
    <div class="field"><label>Notes libres</label><textarea id="i-notes" rows="3">${esc(n.notes)}</textarea></div>
    <div class="actions">
      <button id="i-save" class="primary">Enregistrer</button>
      ${projects.length ? `<select id="i-project" style="width:auto"><option value="">Ajouter au projet…</option>${projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select>` : ""}
      <button id="i-delete" class="danger">Supprimer</button>
    </div>`;

  document.body.classList.add("inspecting");
  $("#close-insp").addEventListener("click", () => document.body.classList.remove("inspecting"));
  $("#i-compose")?.addEventListener("click", () => openCompose(id));
  $("#s-gen")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    $("#s-status").textContent = "Génération du sprite…";
    try {
      await api(`/sprites/${encodeURIComponent(id)}`, { method: "POST", body: { expression: $("#s-expr")?.value || "", pose: $("#s-pose")?.value || "" } });
      await refresh();
      select(id);
    } catch (err) {
      $("#s-status").textContent = err.message;
      $("#s-status").className = "status error";
      e.target.disabled = false;
    }
  });
  document.querySelectorAll("#inspector .links .chip").forEach((c) => c.addEventListener("click", () => select(c.dataset.id)));
  document.querySelectorAll("#inspector .hero, #inspector .images img").forEach((img) =>
    img.addEventListener("click", () => { $("#lightbox-img").src = img.src; $("#lightbox").showModal(); })
  );
  document.querySelectorAll("#inspector .images img").forEach((img) =>
    img.addEventListener("dblclick", async () => {
      const idx = +img.dataset.idx;
      const reordered = [images[idx], ...images.filter((_, i) => i !== idx)];
      await api(`/notes/${encodeURIComponent(id)}`, { method: "PUT", body: { images: reordered } });
      await refresh();
      select(id);
    })
  );

  $("#i-save").addEventListener("click", async () => {
    const data = {};
    document.querySelectorAll("#inspector [data-key]").forEach((el) => {
      const kind = el.dataset.kind;
      data[el.dataset.key] = kind === "list" ? el.value.split(",").map((s) => s.trim()).filter(Boolean) : kind === "number" ? Number(el.value) || 0 : el.value;
    });
    // un champ corrigé à la main n'est plus « déduit »
    data.inferred = [...inferred].filter((k) => !(k in data) || data[k] === n.data[k]);
    await api(`/notes/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: { name: $("#i-name").value, tags: $("#i-tags").value.split(",").map((s) => s.trim()).filter(Boolean), notes: $("#i-notes").value, data },
    });
    await refresh();
    select(id);
  });

  $("#i-delete").addEventListener("click", async () => {
    if (!confirm(`Supprimer « ${n.name} » du coffre ? Les images restent dans assets/.`)) return;
    await api(`/notes/${encodeURIComponent(id)}`, { method: "DELETE" });
    state.selected = null;
    $("#inspector").className = "empty";
    $("#inspector").textContent = "Sélectionnez un élément du graphe.";
    refresh();
  });

  $("#i-project")?.addEventListener("change", async (e) => {
    if (!e.target.value) return;
    await api(`/projects/${encodeURIComponent(e.target.value)}/items/${encodeURIComponent(id)}`, { method: "POST" });
    await refresh();
    select(id);
  });

  $("#i-generate")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    $("#i-gen-status").textContent = "Génération en cours…";
    try {
      await api(`/generate/${encodeURIComponent(id)}`, { method: "POST", body: { extra: $("#i-extra").value } });
      await refresh();
      select(id);
    } catch (err) {
      $("#i-gen-status").textContent = err.message;
      $("#i-gen-status").className = "status error";
      e.target.disabled = false;
    }
  });
}

// --------------------------------------------------------------- actions
$("#extract").addEventListener("click", async (e) => {
  const text = $("#passage").value;
  if (!text.trim()) return;
  const status = $("#extract-status");
  e.target.disabled = true;
  status.className = "status";
  status.textContent = "Claude lit le passage…";
  try {
    const r = await api("/extract", { method: "POST", body: { text, book: $("#book").value, chapter: $("#chapter").value } });
    status.textContent = `${r.created.length} créé(s), ${r.updated.length} mis à jour, ${r.scenes.length} scène(s).`;
    $("#passage").value = "";
    await refresh();
    if (r.scenes[0]) select(r.scenes[0]);
  } catch (err) {
    status.className = "status error";
    status.textContent = err.message;
  } finally {
    e.target.disabled = false;
  }
});

document.querySelectorAll("#tabs button").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${b.dataset.view}`));
    state.view = b.dataset.view;
    renderView();
  })
);

$("#center").addEventListener("click", (e) => {
  const t = e.target.closest("[data-id]");
  if (t && !t.closest("#view-graph")) select(t.dataset.id);
});

$("#search").addEventListener("input", (e) => { state.query = e.target.value; renderView(); });

$("#project-create").addEventListener("click", async () => {
  const name = $("#project-name").value.trim();
  if (!name) return;
  await api("/projects", { method: "POST", body: { name } });
  $("#project-name").value = "";
  refresh();
});

$("#settings-btn").addEventListener("click", async () => {
  const s = await api("/settings");
  $("#set-style").value = s.style;
  $("#set-provider").value = s.image_provider;
  $("#settings").showModal();
});
$("#settings-save").addEventListener("click", () =>
  api("/settings", { method: "PUT", body: { style: $("#set-style").value, image_provider: $("#set-provider").value } })
);
$("#lightbox").addEventListener("click", () => $("#lightbox").close());

// ----------------------------------------------------------- composition
const comp = { sceneId: null, data: null, sel: null, dirty: false, notes: {} };

function setDirty(v) {
  comp.dirty = v;
  $("#comp-dirty").textContent = v ? "modifications non enregistrées" : "";
}

function openCompose(sceneId) {
  comp.sceneId = sceneId;
  comp.data = null;
  document.querySelector('#tabs button[data-view="compose"]').click();
}

async function renderCompose() {
  const scenes = state.graph.nodes.filter((n) => n.type === "scene").sort((a, b) => (a.order || 0) - (b.order || 0));
  if (!scenes.length) {
    $("#stage").innerHTML = '<div class="empty-bg">Aucune scène : extrayez d\'abord un passage.</div>';
    return;
  }
  if (!comp.sceneId || !scenes.find((s) => s.id === comp.sceneId)) comp.sceneId = state.selected && scenes.find((s) => s.id === state.selected) ? state.selected : scenes[0].id;
  $("#comp-scene").innerHTML = scenes.map((s) => `<option value="${esc(s.id)}" ${s.id === comp.sceneId ? "selected" : ""}>${s.order ?? ""}. ${esc(s.name)}</option>`).join("");
  $("#comp-export").href = `/api/scenes/${encodeURIComponent(comp.sceneId)}/export`;
  const [data, chars, objs] = await Promise.all([
    comp.data ? comp.data : api(`/scenes/${encodeURIComponent(comp.sceneId)}/composition`),
    api("/notes?type=personnage"),
    api("/notes?type=objet"),
  ]);
  comp.data = data;
  comp.notes = Object.fromEntries([...chars, ...objs].map((n) => [n.id, n]));
  const present = new Set(data.layers.map((l) => l.ref));
  $("#comp-add").innerHTML = '<option value="">+ Ajouter un calque…</option>' +
    [...chars, ...objs].filter((n) => !present.has(n.id)).map((n) => `<option value="${esc(n.id)}">${n.type === "objet" ? "◆" : "☺"} ${esc(n.name)}</option>`).join("");
  drawStage();
}

function drawStage() {
  const d = comp.data;
  const stage = $("#stage");
  stage.style.aspectRatio = `${d.width} / ${d.height}`;
  stage.style.backgroundImage = d.background ? `url('${imgUrl(d.background)}')` : "none";
  stage.innerHTML = d.background ? "" : '<div class="empty-bg">Pas de décor : générez une image pour le lieu de la scène.</div>';
  [...d.layers].sort((a, b) => (a.z || 0) - (b.z || 0)).forEach((l) => {
    const name = comp.notes[l.ref]?.name || l.ref;
    const el = document.createElement("div");
    el.className = `layer ${l.flip ? "flip" : ""} ${l.sprite ? "" : "ghost"} ${comp.sel === l.key ? "sel" : ""}`;
    el.dataset.key = l.key;
    el.style.left = `${l.x * 100}%`;
    el.style.top = `${l.y * 100}%`;
    el.style.height = `${l.scale * 100}%`;
    el.style.zIndex = l.z || 0;
    if (l.sprite) {
      el.innerHTML = `<img src="${imgUrl(l.sprite)}" alt=""><span class="tag">${esc(name)}</span>`;
    } else {
      el.style.aspectRatio = "1 / 3";
      el.innerHTML = `${esc(name)}<br>(pas de sprite)`;
    }
    el.addEventListener("pointerdown", (e) => startDrag(e, l, el));
    stage.appendChild(el);
  });
  drawLayerPanel();
}

function startDrag(e, layer, el) {
  e.preventDefault();
  comp.sel = layer.key;
  document.querySelectorAll(".layer").forEach((x) => x.classList.toggle("sel", x === el));
  drawLayerPanel();
  const rect = $("#stage").getBoundingClientRect();
  const off = { x: e.clientX - layer.x * rect.width, y: e.clientY - layer.y * rect.height };
  const move = (ev) => {
    layer.x = +((ev.clientX - off.x) / rect.width).toFixed(4);
    layer.y = +((ev.clientY - off.y) / rect.height).toFixed(4);
    el.style.left = `${layer.x * 100}%`;
    el.style.top = `${layer.y * 100}%`;
    setDirty(true);
  };
  const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

function selectedLayer() {
  return comp.data?.layers.find((l) => l.key === comp.sel);
}

function drawLayerPanel() {
  const l = selectedLayer();
  const panel = $("#layer-panel");
  if (!l) {
    panel.className = "muted";
    panel.innerHTML = "Glissez un calque pour le déplacer · molette pour le redimensionner · F pour le retourner · Suppr pour l'enlever.";
    return;
  }
  const note = comp.notes[l.ref];
  const sprites = note?.data.sprites || [];
  panel.className = "";
  panel.innerHTML = `<b>${esc(note?.name || l.ref)}</b>
    ${sprites.length ? `<label>Sprite <select id="l-sprite">${sprites.map((s) => `<option value="${esc(s.path)}" ${s.path === l.sprite ? "selected" : ""}>${esc(s.expression)} · ${esc(s.pose)}</option>`).join("")}</select></label>`
      : `<button id="l-gen">Générer un sprite</button>`}
    <label>Taille <input id="l-scale" type="range" min="0.05" max="1.6" step="0.01" value="${l.scale}"></label>
    <button id="l-flip">Retourner</button>
    <button id="l-up" title="Passer devant">Devant</button>
    <button id="l-down" title="Passer derrière">Derrière</button>
    <button id="l-edit">Fiche</button>
    <button id="l-del" class="danger">Retirer</button>`;
  const upd = () => { setDirty(true); drawStage(); };
  $("#l-sprite")?.addEventListener("change", (e) => { l.sprite = e.target.value; upd(); });
  $("#l-scale").addEventListener("input", (e) => {
    l.scale = +e.target.value;
    document.querySelector(`.layer[data-key="${CSS.escape(l.key)}"]`).style.height = `${l.scale * 100}%`;
    setDirty(true);
  });
  $("#l-flip").addEventListener("click", () => { l.flip = !l.flip; upd(); });
  $("#l-up").addEventListener("click", () => { l.z = Math.max(...comp.data.layers.map((x) => x.z || 0)) + 1; upd(); });
  $("#l-down").addEventListener("click", () => { l.z = Math.min(...comp.data.layers.map((x) => x.z || 0)) - 1; upd(); });
  $("#l-edit").addEventListener("click", () => select(l.ref));
  $("#l-del").addEventListener("click", removeSelected);
  $("#l-gen")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    e.target.textContent = "Génération…";
    try {
      const r = await api(`/sprites/${encodeURIComponent(l.ref)}`, { method: "POST", body: {} });
      l.sprite = r.sprite.path;
      comp.notes[l.ref] = r.note;
      upd();
    } catch (err) {
      compStatus(err.message, true);
      e.target.disabled = false;
    }
  });
}

function removeSelected() {
  comp.data.layers = comp.data.layers.filter((x) => x.key !== comp.sel);
  comp.sel = null;
  setDirty(true);
  renderCompose();
}

function compStatus(msg, error = false) {
  $("#comp-status").textContent = msg;
  $("#comp-status").className = `status ${error ? "error" : ""}`;
}

async function saveComp() {
  await api(`/scenes/${encodeURIComponent(comp.sceneId)}/composition`, { method: "PUT", body: comp.data });
  setDirty(false);
}

async function compAction(btn, label, fn) {
  btn.disabled = true;
  compStatus(label);
  try {
    await fn();
  } catch (err) {
    compStatus(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

$("#stage").addEventListener("wheel", (e) => {
  const l = selectedLayer();
  if (!l || !e.target.closest(".layer")) return;
  e.preventDefault();
  l.scale = Math.max(0.05, Math.min(1.6, +(l.scale * (e.deltaY < 0 ? 1.05 : 0.95)).toFixed(3)));
  drawStage();
  setDirty(true);
}, { passive: false });
$("#stage").addEventListener("pointerdown", (e) => {
  if (!e.target.closest(".layer")) { comp.sel = null; drawStage(); }
});
window.addEventListener("keydown", (e) => {
  if (state.view !== "compose" || !selectedLayer() || e.target.closest("input, textarea, select")) return;
  if (e.key === "Delete" || e.key === "Backspace") removeSelected();
  if (e.key.toLowerCase() === "f") { selectedLayer().flip = !selectedLayer().flip; setDirty(true); drawStage(); }
});
window.addEventListener("beforeunload", (e) => { if (comp.dirty) e.preventDefault(); });

$("#comp-scene").addEventListener("change", (e) => {
  if (comp.dirty && !confirm("Abandonner les modifications non enregistrées ?")) { e.target.value = comp.sceneId; return; }
  comp.sceneId = e.target.value;
  comp.data = null;
  comp.sel = null;
  setDirty(false);
  renderCompose();
});
$("#comp-add").addEventListener("change", (e) => {
  const n = comp.notes[e.target.value];
  if (!n) return;
  const sprite = (n.data.sprites || [])[0]?.path || null;
  comp.data.layers.push({ key: `${n.id}-${Date.now()}`, ref: n.id, sprite, x: 0.5, y: 0.9, scale: n.type === "objet" ? 0.15 : 0.6, flip: false, z: 10 });
  comp.sel = comp.data.layers.at(-1).key;
  setDirty(true);
  renderCompose();
});
$("#comp-auto").addEventListener("click", (e) => compAction(e.target, "Mise en page…", async () => {
  if (comp.dirty && !confirm("Remplacer la composition actuelle par la mise en page automatique ?")) return;
  comp.data = await api(`/scenes/${encodeURIComponent(comp.sceneId)}/composition/auto`, { method: "POST" });
  comp.sel = null;
  setDirty(false);
  renderCompose();
  compStatus("Mise en page recalculée depuis le graphe de scène.");
}));
$("#comp-save").addEventListener("click", (e) => compAction(e.target, "Enregistrement…", async () => { await saveComp(); compStatus("Composition enregistrée."); }));
$("#comp-render").addEventListener("click", (e) => compAction(e.target, "Rendu…", async () => {
  await saveComp();
  const r = await api(`/scenes/${encodeURIComponent(comp.sceneId)}/render`, { method: "POST" });
  compStatus(`Image enregistrée dans la scène : ${r.image}`);
  $("#lightbox-img").src = `${imgUrl(r.image)}?t=${Date.now()}`;
  $("#lightbox").showModal();
  refresh();
}));
$("#comp-repaint").addEventListener("click", (e) => compAction(e.target, "L'IA repeint la scène…", async () => {
  await saveComp();
  const r = await api(`/scenes/${encodeURIComponent(comp.sceneId)}/repaint`, { method: "POST", body: {} });
  compStatus(`Rendu IA enregistré : ${r.image}`);
  $("#lightbox-img").src = imgUrl(r.image);
  $("#lightbox").showModal();
  refresh();
}));
$("#comp-export").addEventListener("click", async (e) => { if (comp.dirty) { e.preventDefault(); await saveComp(); location.href = e.target.href; } });

refresh();
