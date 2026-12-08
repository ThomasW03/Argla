// Éditeur de sprite : importer une image, la détourer, l'enregistrer comme sprite d'un asset.
//
// Le détourage est un masque (opacité par pixel) posé sur l'image d'origine, jamais modifiée :
//  - Fond uni : retire le fond qui touche les bords (avec une tolérance de couleur).
//  - Baguette magique : clic = retire la zone de couleur proche (Maj+clic : la remet).
//  - Pinceau gomme / restaurer : retouches à la main, bord doux réglable.
//  - Lasso : clics autour du sujet, double-clic pour fermer -> tout ce qui est dehors est retiré.
//  - Détourage IA (optionnel) : modèle MODNet dans le navigateur, retouchable ensuite.
// À l'enregistrement : bord adouci, coupe sous la ligne des pieds, recadrage sur le sujet.

const MAX_SIDE = 1400; // au-delà, l'image est réduite pour rester fluide

export class SpriteEditor {
  constructor(root) {
    this.root = root;
    root.innerHTML = `
      <div class="me-head">
        <b>Importer un sprite</b><span class="se-name muted"></span><span class="spacer"></span>
        <span class="muted se-hint"></span>
        <button class="se-cancel">Annuler</button>
        <button class="se-save primary">Enregistrer le sprite</button>
      </div>
      <div class="me-body se-body">
        <div class="me-parts se-tools"></div>
        <div class="se-view"><div class="se-stage"><canvas class="se-canvas"></canvas><canvas class="se-overlay"></canvas></div></div>
        <div class="me-controls se-options"></div>
      </div>
      <div class="me-status status se-status"></div>`;
    this.view = root.querySelector(".se-view");
    this.canvas = root.querySelector(".se-canvas");
    this.overlay = root.querySelector(".se-overlay");
    this.ctx = this.canvas.getContext("2d");
    this.octx = this.overlay.getContext("2d");
    this.opts = { tool: "wand", tolerance: 32, contiguous: true, brush: 30, hardness: 0.6, feather: 1, feet: 1, bg: "checker", zoom: 1 };
    this.undo = [];
    this.lasso = [];
    root.querySelector(".se-cancel").addEventListener("click", () => this.close(null));
    root.querySelector(".se-save").addEventListener("click", () => this.save());
    this.bindPointer();
    window.addEventListener("keydown", (e) => {
      if (root.hidden) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); this.popUndo(); }
      if (e.key === "Escape" && this.lasso.length) { this.lasso = []; this.drawOverlay(); }
      if (e.key === "Enter" && this.lasso.length > 2) this.closeLasso();
    });
  }

  /** Ouvre l'éditeur sur un fichier image ; se résout avec { blob, expression, pose } ou null. */
  async open(file, assetName) {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Image illisible."));
      i.src = URL.createObjectURL(file);
    });
    const s = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * s), h = Math.round(img.naturalHeight * s);
    this.w = w; this.h = h;
    const src = document.createElement("canvas");
    src.width = w; src.height = h;
    const sg = src.getContext("2d", { willReadFrequently: true });
    sg.drawImage(img, 0, 0, w, h);
    this.src = src;
    this.pixels = sg.getImageData(0, 0, w, h).data;
    // masque initial : l'opacité de l'image (un PNG déjà détouré reste détouré)
    this.mask = new Uint8ClampedArray(w * h);
    for (let i = 0; i < w * h; i++) this.mask[i] = this.pixels[i * 4 + 3];
    this.maskCanvas = document.createElement("canvas");
    this.maskCanvas.width = w; this.maskCanvas.height = h;
    this.undo = [];
    this.lasso = [];
    this.opts.feet = 1;
    for (const c of [this.canvas, this.overlay]) { c.width = w; c.height = h; }
    this.root.querySelector(".se-name").textContent = ` — ${assetName}`;
    this.returnFocus = document.activeElement;
    this.root.hidden = false;
    this.root.querySelector(".se-cancel")?.focus();
    this.renderTools();
    this.renderOptions();
    this.fit();
    this.redraw();
    const alreadyCut = this.mask.some((v) => v < 250);
    this.status(alreadyCut ? "Image déjà détourée (PNG transparent) : retouchez si besoin, puis enregistrez." : "Commencez par « Fond uni » ou la baguette magique sur le fond.");
    return new Promise((resolve) => (this.resolve = resolve));
  }

  // ------------------------------------------------------------- affichage
  fit() {
    const vw = this.view.clientWidth - 24, vh = this.view.clientHeight - 24;
    this.base = Math.min(vw / this.w, vh / this.h, 1);
    this.applyZoom();
  }

  applyZoom() {
    const z = this.base * this.opts.zoom;
    for (const c of [this.canvas, this.overlay]) { c.style.width = `${this.w * z}px`; c.style.height = `${this.h * z}px`; }
    this.root.querySelector(".se-stage").style.width = `${this.w * z}px`;
    this.root.querySelector(".se-stage").style.height = `${this.h * z}px`;
  }

  syncMaskCanvas() {
    const mg = this.maskCanvas.getContext("2d");
    const d = mg.createImageData(this.w, this.h);
    for (let i = 0; i < this.mask.length; i++) { d.data[i * 4 + 3] = this.mask[i]; }
    mg.putImageData(d, 0, 0);
  }

  redraw() {
    this.syncMaskCanvas();
    const g = this.ctx;
    g.clearRect(0, 0, this.w, this.h);
    const bgs = { dark: "#1b1b21", light: "#f2f2f2", magenta: "#ff00cc" };
    if (this.opts.bg === "checker") {
      const s = Math.max(8, Math.round(this.w / 60));
      for (let y = 0; y < this.h; y += s) for (let x = 0; x < this.w; x += s) {
        g.fillStyle = ((x / s + y / s) & 1) ? "#cfcfd4" : "#9c9ca4";
        g.fillRect(x, y, s, s);
      }
    } else { g.fillStyle = bgs[this.opts.bg]; g.fillRect(0, 0, this.w, this.h); }
    // image × masque, via un calque
    const layer = document.createElement("canvas");
    layer.width = this.w; layer.height = this.h;
    const lg = layer.getContext("2d");
    lg.drawImage(this.src, 0, 0);
    lg.globalCompositeOperation = "destination-in";
    lg.drawImage(this.maskCanvas, 0, 0);
    // ce qui est retiré reste visible en fantôme, pour savoir où restaurer
    g.globalAlpha = 0.18;
    g.drawImage(this.src, 0, 0);
    g.globalAlpha = 1;
    g.drawImage(layer, 0, 0);
    this.drawOverlay();
  }

  redrawSoon() {
    if (this.pending) return;
    this.pending = requestAnimationFrame(() => { this.pending = 0; this.redraw(); });
  }

  drawOverlay(cursor) {
    const g = this.octx;
    g.clearRect(0, 0, this.w, this.h);
    const lw = Math.max(1.5, 2 / (this.base * this.opts.zoom));
    // ligne des pieds
    const fy = this.opts.feet * this.h;
    if (this.opts.feet < 0.999) {
      g.fillStyle = "rgba(255,60,90,0.18)";
      g.fillRect(0, fy, this.w, this.h - fy);
    }
    g.strokeStyle = "#ff4d6d";
    g.lineWidth = lw;
    g.setLineDash([8 * lw, 6 * lw]);
    g.beginPath(); g.moveTo(0, fy); g.lineTo(this.w, fy); g.stroke();
    g.setLineDash([]);
    // lasso en cours
    if (this.lasso.length) {
      g.strokeStyle = "#a78bfa";
      g.fillStyle = "rgba(167,139,250,0.12)";
      g.beginPath();
      this.lasso.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      if (cursor) g.lineTo(cursor.x, cursor.y);
      g.fill(); g.stroke();
    }
    // cercle du pinceau
    if (cursor && (this.opts.tool === "erase" || this.opts.tool === "restore")) {
      g.strokeStyle = this.opts.tool === "erase" ? "#ff4d6d" : "#4dd2ff";
      g.beginPath(); g.arc(cursor.x, cursor.y, this.opts.brush, 0, Math.PI * 2); g.stroke();
    }
  }

  // ------------------------------------------------------------- outils
  pushUndo() {
    this.undo.push(this.mask.slice());
    if (this.undo.length > 25) this.undo.shift();
  }

  popUndo() {
    const m = this.undo.pop();
    if (m) { this.mask = m; this.redraw(); }
  }

  /** Zone de couleur proche du pixel (x, y) ; contiguë ou dans toute l'image. */
  colorRegion(x, y) {
    const { w, h, pixels: p } = this;
    const i0 = (y * w + x) * 4, r0 = p[i0], g0 = p[i0 + 1], b0 = p[i0 + 2];
    const tol = this.opts.tolerance, tol2 = tol * tol * 3;
    const near = (i) => { const dr = p[i * 4] - r0, dg = p[i * 4 + 1] - g0, db = p[i * 4 + 2] - b0; return dr * dr + dg * dg + db * db <= tol2; };
    const out = new Uint8Array(w * h);
    if (!this.opts.contiguous) { for (let i = 0; i < w * h; i++) if (near(i)) out[i] = 1; return out; }
    const stack = new Int32Array(w * h);
    let top = 0;
    stack[top++] = y * w + x;
    out[y * w + x] = 1;
    while (top) {
      const i = stack[--top], cx = i % w, cy = (i - cx) / w;
      for (const [nx, ny] of [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]]) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (!out[j] && near(j)) { out[j] = 1; stack[top++] = j; }
      }
    }
    return out;
  }

  applyRegion(region, value) {
    for (let i = 0; i < region.length; i++) if (region[i]) this.mask[i] = value;
  }

  wand(x, y, restore) {
    this.pushUndo();
    this.applyRegion(this.colorRegion(x, y), restore ? 255 : 0);
    this.redraw();
  }

  /** Fond uni : baguette lancée depuis les bords (coins + milieux), seulement là où c'est proche du fond. */
  autoBackground() {
    this.pushUndo();
    const { w, h } = this;
    const contiguous = this.opts.contiguous;
    this.opts.contiguous = true;
    const seeds = [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1], [w >> 1, 0], [w >> 1, h - 1], [0, h >> 1], [w - 1, h >> 1],
      [w >> 2, 0], [(3 * w) >> 2, 0], [w >> 2, h - 1], [(3 * w) >> 2, h - 1]];
    for (const [x, y] of seeds) if (this.mask[y * w + x] > 0) this.applyRegion(this.colorRegion(x, y), 0);
    this.opts.contiguous = contiguous;
    this.redraw();
  }

  brushAt(x, y, restore) {
    const r = this.opts.brush, hard = this.opts.hardness, { w, h } = this;
    for (let yy = Math.max(0, Math.floor(y - r)); yy <= Math.min(h - 1, Math.ceil(y + r)); yy++) {
      for (let xx = Math.max(0, Math.floor(x - r)); xx <= Math.min(w - 1, Math.ceil(x + r)); xx++) {
        const d = Math.hypot(xx - x, yy - y) / r;
        if (d > 1) continue;
        const a = d < hard ? 1 : 1 - (d - hard) / (1 - hard + 1e-6);
        const i = yy * w + xx;
        this.mask[i] = restore ? Math.max(this.mask[i], a * 255) : Math.min(this.mask[i], (1 - a) * 255);
      }
    }
  }

  closeLasso() {
    if (this.lasso.length < 3) return;
    this.pushUndo();
    const c = document.createElement("canvas");
    c.width = this.w; c.height = this.h;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.beginPath();
    this.lasso.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.fill();
    const inside = g.getImageData(0, 0, this.w, this.h).data;
    const keepInside = !this.lassoRestore;
    for (let i = 0; i < this.mask.length; i++) {
      const ins = inside[i * 4 + 3] > 127;
      if (keepInside && !ins) this.mask[i] = 0;
      if (!keepInside && ins) this.mask[i] = 255;
    }
    this.lasso = [];
    this.redraw();
  }

  async aiCutout() {
    this.status("Chargement du modèle de détourage (première fois : téléchargement d'environ 26 Mo)…");
    const { pipeline, RawImage } = await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@3");
    this.segmenter ||= await pipeline("background-removal", "Xenova/modnet", { dtype: "fp32" });
    this.status("Détourage en cours…");
    const blob = await new Promise((r) => this.src.toBlob(r, "image/png"));
    const out = await this.segmenter(await RawImage.fromBlob(blob));
    let res = Array.isArray(out) ? out[0] : out;
    if (res.width !== this.w || res.height !== this.h) res = await res.resize(this.w, this.h);
    const ch = res.channels;
    this.pushUndo();
    for (let i = 0; i < this.mask.length; i++) {
      const a = ch === 4 ? res.data[i * 4 + 3] : res.data[i * ch];
      this.mask[i] = Math.min(this.mask[i], a); // l'IA ne fait que retirer : les retouches déjà faites restent
    }
    this.redraw();
    this.status("Détourage IA appliqué : vérifiez les bords, retouchez au pinceau si besoin.");
  }

  // ------------------------------------------------------------- souris
  toImage(e) {
    const r = this.overlay.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * this.w, y: ((e.clientY - r.top) / r.height) * this.h };
  }

  bindPointer() {
    const ov = this.overlay;
    let painting = false;
    ov.addEventListener("pointerdown", (e) => {
      const p = this.toImage(e), t = this.opts.tool;
      const x = Math.max(0, Math.min(this.w - 1, Math.round(p.x))), y = Math.max(0, Math.min(this.h - 1, Math.round(p.y)));
      if (t === "wand") this.wand(x, y, e.shiftKey);
      else if (t === "feet") { this.opts.feet = Math.max(0.05, Math.min(1, p.y / this.h)); this.drawOverlay(); this.dragFeet = true; }
      else if (t === "lasso") { this.lassoRestore = e.shiftKey; this.lasso.push([p.x, p.y]); this.drawOverlay(p); }
      else { this.pushUndo(); painting = true; ov.setPointerCapture(e.pointerId); this.brushAt(p.x, p.y, t === "restore"); this.redraw(); }
    });
    ov.addEventListener("pointermove", (e) => {
      const p = this.toImage(e);
      if (painting) { this.brushAt(p.x, p.y, this.opts.tool === "restore"); this.redrawSoon(); }
      if (this.dragFeet && e.buttons) { this.opts.feet = Math.max(0.05, Math.min(1, p.y / this.h)); }
      this.drawOverlay(p);
    });
    ov.addEventListener("pointerup", () => { painting = false; this.dragFeet = false; });
    ov.addEventListener("dblclick", () => { if (this.opts.tool === "lasso") { this.lasso.pop(); this.closeLasso(); } });
    this.view.addEventListener("wheel", (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      this.opts.zoom = Math.max(0.5, Math.min(8, this.opts.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      this.applyZoom();
    }, { passive: false });
  }

  // ------------------------------------------------------------- panneaux
  renderTools() {
    const tools = [
      ["wand", "Baguette magique", "Clic sur le fond : le retirer · Maj+clic : remettre la zone"],
      ["erase", "Gomme", "Glisser pour effacer"],
      ["restore", "Restaurer", "Glisser pour remettre ce qui a été effacé"],
      ["lasso", "Lasso", "Clics autour du sujet, double-clic ou Entrée pour fermer : le dehors est retiré (Maj : remettre le dedans)"],
      ["feet", "Ligne des pieds", "Clic ou glisser : tout ce qui est sous la ligne sera coupé"],
    ];
    const box = this.root.querySelector(".se-tools");
    const hadFocus = box.contains(document.activeElement);
    box.innerHTML = `<h3>Outils</h3>${tools.map(([k, l]) => `<button type="button" class="me-part ${this.opts.tool === k ? "sel" : ""}" data-t="${k}" aria-pressed="${this.opts.tool === k}">${l}</button>`).join("")}
      <h3>Automatique</h3>
      <button class="se-auto" style="width:100%;margin-bottom:6px">Fond uni (depuis les bords)</button>
      <button class="se-ai" style="width:100%">Détourage IA (optionnel)</button>
      <p class="muted">L'IA tourne dans le navigateur (modèle MODNet, téléchargé une fois). Elle convient surtout aux personnes ; retouchez ensuite.</p>
      <h3>Historique</h3>
      <button class="se-undo" style="width:100%;margin-bottom:6px">Annuler (Ctrl+Z)</button>
      <button class="se-reset" style="width:100%">Tout remettre</button>`;
    const hint = tools.find(([k]) => k === this.opts.tool)?.[2] || "";
    this.root.querySelector(".se-hint").textContent = `${hint} · Ctrl+molette : zoom`;
    box.querySelectorAll("[data-t]").forEach((el) => el.addEventListener("click", () => { this.opts.tool = el.dataset.t; this.lasso = []; this.renderTools(); this.renderOptions(); this.drawOverlay(); }));
    if (hadFocus) box.querySelector(".me-part.sel")?.focus();
    box.querySelector(".se-auto").addEventListener("click", () => this.autoBackground());
    box.querySelector(".se-ai").addEventListener("click", async (e) => {
      e.target.disabled = true;
      try { await this.aiCutout(); } catch (err) { this.status(`Détourage IA impossible : ${err.message}`, true); }
      e.target.disabled = false;
    });
    box.querySelector(".se-undo").addEventListener("click", () => this.popUndo());
    box.querySelector(".se-reset").addEventListener("click", () => { this.pushUndo(); this.mask.fill(255); this.redraw(); });
  }

  renderOptions() {
    const o = this.opts;
    const slider = (k, label, min, max, step) => `<label class="field"><span>${label}</span><input type="range" data-o="${k}" min="${min}" max="${max}" step="${step}" value="${o[k]}"><span class="val">${o[k]}</span></label>`;
    const box = this.root.querySelector(".se-options");
    box.innerHTML = `
      <h3>Réglages</h3>
      ${o.tool === "wand" ? `${slider("tolerance", "Tolérance", 1, 120, 1)}<label class="field wide"><span>Zone</span><span><input type="checkbox" data-o="contiguous" ${o.contiguous ? "checked" : ""}> d'un seul tenant</span></label>` : ""}
      ${o.tool === "erase" || o.tool === "restore" ? `${slider("brush", "Taille", 2, 200, 1)}${slider("hardness", "Dureté du bord", 0, 0.95, 0.05)}` : ""}
      ${slider("tolerance", "Tolérance du fond uni", 1, 120, 1).replace('data-o="tolerance"', 'data-o="tolerance" data-dup="1"')}
      ${slider("feather", "Adoucir le bord (px)", 0, 6, 0.5)}
      ${slider("zoom", "Zoom", 0.5, 8, 0.1)}
      <label class="field wide"><span>Fond d'aperçu</span><select data-o="bg">${[["checker", "Damier"], ["dark", "Sombre"], ["light", "Clair"], ["magenta", "Magenta (repérer les restes)"]].map(([k, l]) => `<option value="${k}" ${o.bg === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <h3>Sprite</h3>
      <input class="se-expr" placeholder="Expression (neutre)">
      <input class="se-pose" placeholder="Pose (debout)" style="margin-top:6px">
      <p class="muted">À l'enregistrement : bord adouci, coupe sous la ligne des pieds, recadrage sur le sujet. Le bas du sprite est posé au sol dans la scène.</p>`;
    if (o.tool === "wand") box.querySelector("[data-dup]")?.closest("label").remove(); // pas deux fois le même réglage
    box.querySelectorAll("input[type=range][data-o]").forEach((el) => el.addEventListener("input", () => {
      o[el.dataset.o] = +el.value;
      el.nextElementSibling.textContent = el.value;
      if (el.dataset.o === "zoom") this.applyZoom();
    }));
    box.querySelector("[data-o=contiguous]")?.addEventListener("change", (e) => (o.contiguous = e.target.checked));
    box.querySelector("select[data-o=bg]").addEventListener("change", (e) => { o.bg = e.target.value; this.redraw(); });
  }

  status(msg, error = false) {
    const el = this.root.querySelector(".se-status");
    el.textContent = msg;
    el.className = `me-status status se-status ${error ? "error" : ""}`;
  }

  // ------------------------------------------------------------- export
  async save() {
    const { w, h } = this;
    this.syncMaskCanvas();
    const out = document.createElement("canvas");
    out.width = w; out.height = h;
    const g = out.getContext("2d");
    g.drawImage(this.src, 0, 0);
    // masque adouci
    const m = document.createElement("canvas");
    m.width = w; m.height = h;
    const mg = m.getContext("2d");
    mg.filter = this.opts.feather > 0 ? `blur(${this.opts.feather}px)` : "none";
    mg.drawImage(this.maskCanvas, 0, 0);
    g.globalCompositeOperation = "destination-in";
    g.drawImage(m, 0, 0);
    // coupe sous la ligne des pieds
    if (this.opts.feet < 0.999) { g.globalCompositeOperation = "destination-out"; g.fillRect(0, this.opts.feet * h, w, h); }
    // le sujet doit exister
    const a = g.getImageData(0, 0, w, h).data;
    let any = false;
    for (let i = 3; i < a.length; i += 4) if (a[i] > 20) { any = true; break; }
    if (!any) { this.status("Le sprite est vide : tout a été retiré.", true); return; }
    const blob = await new Promise((r) => out.toBlob(r, "image/png"));
    this.close({
      blob,
      expression: this.root.querySelector(".se-expr").value.trim() || "neutre",
      pose: this.root.querySelector(".se-pose").value.trim() || "debout",
    });
  }

  close(result) {
    this.root.hidden = true;
    this.returnFocus?.focus?.();
    this.resolve?.(result);
    this.resolve = null;
  }
}
