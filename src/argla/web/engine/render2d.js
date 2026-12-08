// Rendu 2D du moteur Argla (Canvas 2D).
//
// Chaîne de rendu, du fond vers l'avant :
//   décor (+ flou de profondeur)  ->  pour chaque entité, de la plus lointaine à la plus proche :
//   ombre de contact + ombre portée projetée au sol  ->  sprite éclairé (teinte de la lumière,
//   modelé directionnel, liseré de contre-jour, occlusion aux pieds, brume selon la distance,
//   flou de mise au point)  ->  post-traitement (étalonnage, exposition, bloom, vignettage, grain).
//
// Les tailles et positions viennent de la caméra (scene.js) : un personnage plus loin est
// automatiquement plus petit, plus haut à l'écran, plus brumeux et plus flou.

import { camera, shadowVector } from "./scene.js";
import { calibrate, depthAt } from "./depth.js";

const hexRgb = (h) => {
  const n = parseInt(h.replace("#", "").padEnd(6, "0").slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const css = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const luma = (c) => (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;

function canvas(w, h) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

const GRADE_LAYERS = {
  neutre: [],
  chaud: [["soft-light", "#ffb070", 0.28], ["screen", "#ff9a50", 0.04]],
  froid: [["soft-light", "#6f9fff", 0.3], ["multiply", "#dde8ff", 0.25]],
  cinema: [["soft-light", "#1f7a8c", 0.35], ["screen", "#ff9a50", 0.07]],
  nuit: [["multiply", "#4b63a8", 0.45], ["screen", "#0a1a40", 0.15]],
  reve: [["screen", "#ffd6f2", 0.14], ["soft-light", "#fff0c0", 0.2]],
  sepia: [["soft-light", "#c08a50", 0.4]],
};
const GRADE_FILTER = { nuit: "saturate(0.7)", sepia: "sepia(0.55)", reve: "saturate(0.9)" };

export class Renderer2D {
  constructor(resolveUrl = (p) => p) {
    this.resolveUrl = resolveUrl;
    this.images = new Map(); // url -> HTMLImageElement
    this.silhouettes = new Map(); // url -> canvas noir
    this.avgColors = new Map(); // url -> [r,g,b]
    this.noise = null;
  }

  // -------------------------------------------------------------- images
  load(path) {
    if (!path) return Promise.resolve(null);
    const url = this.resolveUrl(path);
    if (this.images.has(url)) {
      const img = this.images.get(url);
      return img.complete ? Promise.resolve(img) : new Promise((r) => img.addEventListener("load", () => r(img), { once: true }));
    }
    const img = new Image();
    this.images.set(url, img);
    return new Promise((resolve) => {
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  img(path) {
    const img = path && this.images.get(this.resolveUrl(path));
    return img && img.complete && img.naturalWidth ? img : null;
  }

  /** Charge toutes les images dont la scène a besoin. */
  prepare(scene, assets) {
    const paths = [backdropPath(scene, assets), depthPath(scene, assets), ...scene.entities.map((e) => spriteFor(e, assets[e.asset]))];
    return Promise.all(paths.map((p) => this.load(p)));
  }

  silhouette(img) {
    if (!this.silhouettes.has(img.src)) {
      const c = canvas(img.naturalWidth, img.naturalHeight);
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      g.globalCompositeOperation = "source-in";
      g.fillStyle = "#000";
      g.fillRect(0, 0, c.width, c.height);
      this.silhouettes.set(img.src, c);
    }
    return this.silhouettes.get(img.src);
  }

  averageColor(img) {
    if (!this.avgColors.has(img.src)) {
      const c = canvas(1, 1);
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(img, 0, 0, 1, 1);
      const d = g.getImageData(0, 0, 1, 1).data;
      this.avgColors.set(img.src, [d[0], d[1], d[2]]);
    }
    return this.avgColors.get(img.src);
  }

  /**
   * Carte des distances du décor (basse résolution), recalée sur la caméra de la scène.
   * Sert à masquer les parties d'une entité qui sont derrière un relief du décor.
   */
  depthMap(scene, assets) {
    const dimg = this.img(depthPath(scene, assets));
    if (!dimg) return null;
    const c = scene.camera;
    const key = `${dimg.src}|${c.fov}|${c.height}|${c.horizon}`;
    if (this.zmap?.key === key) return this.zmap;
    const w = 384, h = Math.round(w * scene.height / scene.width);
    const cv = canvas(w, h);
    const g = cv.getContext("2d", { willReadFrequently: true });
    g.drawImage(dimg, 0, 0, w, h);
    const px = g.getImageData(0, 0, w, h).data;
    const disp = new Float32Array(w * h);
    for (let i = 0; i < disp.length; i++) disp[i] = px[i * 4];
    const cal = calibrate(disp, w, h, c);
    const z = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) z[y * w + x] = depthAt(disp[y * w + x], (y + 0.5) / h, cal, c);
    this.zmap = { key, w, h, z, masks: new Map() };
    return this.zmap;
  }

  /** Masque (canvas basse résolution) des pixels du décor plus proches que la distance z. */
  occluder(zmap, z) {
    const bucket = Math.round(Math.log(z) * 40); // ~2,5 % de précision
    if (zmap.masks.has(bucket)) return zmap.masks.get(bucket);
    const limit = Math.exp(bucket / 40) * 0.97;
    const cv = canvas(zmap.w, zmap.h);
    const g = cv.getContext("2d");
    const img = g.createImageData(zmap.w, zmap.h);
    let any = false;
    for (let i = 0; i < zmap.z.length; i++) if (zmap.z[i] < limit) { img.data[i * 4 + 3] = 255; any = true; }
    g.putImageData(img, 0, 0);
    const m = any ? cv : null;
    zmap.masks.set(bucket, m);
    return m;
  }

  noiseCanvas() {
    if (!this.noise) {
      const c = canvas(160, 160);
      const g = c.getContext("2d");
      const data = g.createImageData(160, 160);
      for (let i = 0; i < data.data.length; i += 4) {
        const v = 128 + (Math.random() - 0.5) * 255;
        data.data[i] = data.data[i + 1] = data.data[i + 2] = v;
        data.data[i + 3] = 255;
      }
      g.putImageData(data, 0, 0);
      this.noise = c;
    }
    return this.noise;
  }

  // -------------------------------------------------------------- rendu
  /**
   * Dessine la scène dans `target` (dont la taille fixe la résolution).
   * options.helpers : horizon, grille au sol, sélection (éditeur uniquement).
   * Renvoie les zones cliquables des entités, en pixels du canvas.
   */
  render(target, scene, assets, options = {}) {
    const W = target.width, H = target.height;
    const k = W / scene.width; // échelle des effets (flous, liserés) selon la résolution
    const ctx = target.getContext("2d");
    const cam = camera(scene, W, H);
    const L = scene.light;
    const key = hexRgb(L.color);
    const fog = hexRgb(scene.atmosphere.fog);
    const bgPath = backdropPath(scene, assets);
    const bg = this.img(bgPath);

    let ambient = hexRgb(L.ambient);
    if (L.autoAmbient && bg) ambient = mix(ambient, this.averageColor(bg), 0.5);

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.filter = "none";

    // 1. décor ------------------------------------------------------------
    const coc = (z) => scene.lens.aperture * 18 * k * Math.abs(1 / z - 1 / scene.lens.focus);
    const bgBlur = scene.lens.aperture * 18 * k * (1 / scene.lens.focus);
    if (bg) {
      ctx.filter = bgBlur > 0.3 ? `blur(${bgBlur.toFixed(1)}px)` : "none";
      drawCover(ctx, bg, W, H, bgBlur);
      ctx.filter = "none";
    } else {
      const sky = ctx.createLinearGradient(0, 0, 0, cam.horizon);
      sky.addColorStop(0, css(mix(ambient, [0, 0, 0], 0.3)));
      sky.addColorStop(1, css(mix(fog, key, 0.3)));
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, W, cam.horizon);
      const ground = ctx.createLinearGradient(0, cam.horizon, 0, H);
      ground.addColorStop(0, css(mix(fog, ambient, 0.5)));
      ground.addColorStop(1, css(mix(ambient, [0, 0, 0], 0.55)));
      ctx.fillStyle = ground;
      ctx.fillRect(0, cam.horizon, W, H - cam.horizon);
    }

    if (options.helpers?.grid) this.drawGrid(ctx, cam);

    // 2. entités, de la plus lointaine à la plus proche --------------------
    const hits = [];
    const zmap = scene.backdropRelief !== false ? this.depthMap(scene, assets) : null;
    const shadowDir = shadowVector(L);
    const shadowStrength = Math.max(0, Math.min(1, L.intensity * (0.35 + luma(key) - luma(ambient) * 0.6)));
    const ordered = [...scene.entities].sort((a, b) => b.z - a.z);

    for (const e of ordered) {
      if (e.z <= 0.3) continue;
      const spritePath = spriteFor(e, assets[e.asset]);
      const img = this.img(spritePath);
      if (!img && spritePath) this.load(spritePath).then((i) => i && this.onLoad?.()); // vue pas encore chargée
      const feet = cam.project(e.x, e.lift || 0, e.z);
      const ground = cam.project(e.x, 0, e.z);
      if (!feet) continue;
      const pxH = cam.size(e.height, e.z);
      const pxW = img ? (pxH * img.naturalWidth) / img.naturalHeight : pxH * 0.35;
      const blur = coc(e.z);

      // ombres
      if (img) this.drawShadows(ctx, e, img, cam, ground, pxW, pxH, shadowDir, shadowStrength, k);

      // sprite éclairé
      const left = feet.x - pxW / 2, top = feet.y - pxH;
      if (img) {
        // sprites dessinés (anime, pixel) : seulement teintés par la lumière, sans dégradés qui
        // brouilleraient les aplats ; le pixel art garde des bords nets
        const spriteStyle = assets[e.asset]?.sprites?.find((x) => x.path === spritePath)?.style;
        const flat = spriteStyle === "anime" || spriteStyle === "pixel";
        const crisp = spriteStyle === "pixel";
        let lit = this.lightSprite(img, pxW, pxH, e, L, key, ambient, fog, scene.atmosphere.density, k, flat, crisp);
        const mask = zmap && this.occluder(zmap, e.z);
        if (e.flip || mask) {
          // passage par un calque à l'échelle de l'écran : retournement, puis découpe par le décor
          const layer = canvas(pxW, pxH);
          const lg = layer.getContext("2d");
          if (e.flip) { lg.translate(layer.width, 0); lg.scale(-1, 1); }
          lg.drawImage(lit, 0, 0, layer.width, layer.height);
          if (mask) {
            lg.setTransform(1, 0, 0, 1, 0, 0);
            lg.globalCompositeOperation = "destination-out";
            const sx = zmap.w / W, sy = zmap.h / H;
            lg.drawImage(mask, left * sx, top * sy, pxW * sx, pxH * sy, 0, 0, layer.width, layer.height);
          }
          lit = layer;
        }
        ctx.save();
        ctx.filter = blur > 0.3 ? `blur(${blur.toFixed(1)}px)` : "none";
        ctx.imageSmoothingEnabled = !crisp;
        ctx.drawImage(lit, left, top, pxW, pxH);
        ctx.imageSmoothingEnabled = true;
        ctx.restore();
      } else {
        ctx.strokeStyle = "rgba(255,255,255,.7)";
        ctx.setLineDash([6 * k, 4 * k]);
        ctx.lineWidth = 2 * k;
        ctx.strokeRect(left, top, pxW, pxH);
        ctx.setLineDash([]);
      }
      hits.push({ key: e.key, x: left, y: top, w: pxW, h: pxH, feet });
    }

    // 3. post-traitement ----------------------------------------------------
    this.post(target, scene, k);

    // 4. aides de l'éditeur (jamais dans l'export) ------------------------------
    if (options.helpers) this.drawHelpers(ctx, cam, hits, options, k);

    ctx.restore();
    return hits;
  }

  drawShadows(ctx, e, img, cam, ground, pxW, pxH, dir, strength, k) {
    if (!ground || strength <= 0.01) return;
    const lifted = (e.lift || 0) > 0.05;
    // ombre de contact : ancre l'entité au sol
    // largeur basée sur la taille de l'entité (un sprite fin a quand même des pieds qui touchent le sol)
    const cw = Math.max(pxW * 1.1, pxH * 0.38) * (lifted ? 0.6 : 1), ch = Math.max(3, cw * 0.2);
    const fade = lifted ? Math.max(0.15, 1 - e.lift / 2) : 1;
    for (const [r, a] of [[1, 0.45], [0.45, 0.4]]) { // halo doux + cœur sombre (occlusion)
      ctx.save();
      ctx.translate(ground.x, ground.y);
      ctx.scale(1, ch / cw);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, (cw / 2) * r);
      g.addColorStop(0, `rgba(0,0,0,${a * fade * (0.5 + 0.5 * strength)})`);
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, (cw / 2) * r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    if (lifted) return;

    // ombre portée : la silhouette couchée au sol, dans la direction opposée à la lumière
    // soleil rasant : on plafonne la longueur pour garder une ombre lisible
    const cap = Math.min(1, 3 / Math.hypot(dir.dx, dir.dz));
    const tip = cam.project(e.x + dir.dx * e.height * cap, 0, e.z + dir.dz * e.height * cap);
    if (!tip) return;
    const tx = tip.x - ground.x, ty = tip.y - ground.y;
    const len = Math.hypot(tx, ty);
    ctx.save();
    ctx.globalAlpha = Math.min(0.75, 0.6 * strength * (0.6 + 0.4 * cap));
    ctx.filter = `blur(${(1.5 * k + len * 0.012).toFixed(1)}px)`;
    // repère local : (u, v) avec les pieds en (0, 0) et la tête en (0, -pxH) -> la tête va sur le bout de l'ombre
    ctx.setTransform(1, 0, -tx / pxH, -ty / pxH, ground.x, ground.y);
    if (e.flip) ctx.scale(-1, 1);
    ctx.drawImage(this.silhouette(img), -pxW / 2, -pxH, pxW, pxH);
    ctx.restore();
  }

  lightSprite(img, pxW, pxH, e, L, key, ambient, fog, density, k, flat = false, crisp = false) {
    // On travaille à la taille d'affichage (au moins 1 px), plafonnée pour rester rapide.
    const s = Math.min(1, 900 / Math.max(pxW, pxH));
    const w = Math.max(1, pxW * s), h = Math.max(1, pxH * s);
    const c = canvas(w, h);
    const g = c.getContext("2d");
    g.imageSmoothingEnabled = !crisp;
    g.drawImage(img, 0, 0, c.width, c.height);

    const az = (L.azimuth * Math.PI) / 180;
    // côté éclairé à l'écran (en tenant compte du retournement du sprite, appliqué après)
    const side = Math.sin(az) * (e.flip ? -1 : 1); // >0 : lumière à droite
    const front = Math.cos(az); // >0 : lumière de face, <0 : contre-jour
    const I = L.intensity;

    // a) teinte globale : mélange lumière ambiante / lumière principale
    const lit = Math.max(0, 0.35 + 0.45 * front) * I;
    let tint = mix(ambient, key, Math.min(1, 0.25 + lit));
    const m = Math.max(...tint, 1);
    // la teinte donne la couleur, la luminosité vient de la quantité de lumière reçue :
    // en contre-jour, la face visible ne reçoit que l'ambiante -> silhouette sombre
    const bright = Math.max(0.3, Math.min(1, 0.3 + lit * 0.75 + luma(ambient) * 0.45));
    tint = tint.map((v) => Math.min(255, (v / m) * 255 * bright));
    g.globalCompositeOperation = "multiply";
    g.fillStyle = css(tint);
    g.fillRect(0, 0, c.width, c.height);

    if (flat) {
      g.globalCompositeOperation = "destination-in";
      g.drawImage(img, 0, 0, c.width, c.height);
      return this.haze(g, c, e, fog, density);
    }

    // b) modelé directionnel : côté lumière réchauffé, côté opposé assombri
    const grad = g.createLinearGradient(side >= 0 ? c.width : 0, 0, side >= 0 ? 0 : c.width, 0);
    const amt = Math.abs(side) * I;
    grad.addColorStop(0, css(key, 0.55 * amt));
    grad.addColorStop(0.5, css(key, 0));
    grad.addColorStop(1, css([0, 0, 0], 0));
    g.globalCompositeOperation = "soft-light";
    g.fillStyle = grad;
    g.fillRect(0, 0, c.width, c.height);
    const shade = g.createLinearGradient(side >= 0 ? 0 : c.width, 0, side >= 0 ? c.width : 0, 0);
    shade.addColorStop(0, css(mix(ambient, [0, 0, 0], 0.4), 0.45 * amt));
    shade.addColorStop(0.6, css(ambient, 0));
    g.globalCompositeOperation = "multiply";
    g.fillStyle = shade;
    g.fillRect(0, 0, c.width, c.height);

    // c) lumière du ciel en haut, occlusion aux pieds
    const vert = g.createLinearGradient(0, 0, 0, c.height);
    vert.addColorStop(0, "rgba(255,255,255,0)");
    vert.addColorStop(0.82, "rgba(0,0,0,0)");
    vert.addColorStop(1, `rgba(0,0,0,${0.35 * (e.lift ? 0.3 : 1)})`);
    g.globalCompositeOperation = "multiply";
    g.fillStyle = vert;
    g.fillRect(0, 0, c.width, c.height);

    // remettre la forme du sprite (les modes de fusion ont débordé sur le transparent)
    g.globalCompositeOperation = "destination-in";
    g.drawImage(img, 0, 0, c.width, c.height);

    // d) liseré de contre-jour : bande intérieure du côté de la lumière
    const rim = I * (0.15 + 0.85 * Math.max(0, -front)) * (0.4 + 0.6 * Math.abs(side) + 0.5 * Math.max(0, -front));
    if (rim > 0.05) {
      const off = Math.max(1.2, c.height * 0.01);
      const band = canvas(c.width, c.height);
      const b = band.getContext("2d");
      b.drawImage(img, 0, 0, c.width, c.height);
      b.globalCompositeOperation = "source-in";
      b.fillStyle = css(key);
      b.fillRect(0, 0, c.width, c.height);
      b.globalCompositeOperation = "destination-out";
      const shifts = Math.abs(side) > 0.25 ? [[-Math.sign(side) * off, off * 0.4]] : [[-off, off * 0.4], [off, off * 0.4]];
      for (const [dx, dy] of shifts) b.drawImage(img, dx, dy, c.width, c.height);
      g.globalCompositeOperation = "screen";
      g.globalAlpha = Math.min(1, rim);
      g.filter = `blur(${(0.6 * k * s).toFixed(2)}px)`;
      g.drawImage(band, 0, 0);
      g.filter = "none";
      g.globalAlpha = 1;
    }

    return this.haze(g, c, e, fog, density);
  }

  /** Brume : plus c'est loin, plus la couleur tend vers celle de l'atmosphère. */
  haze(g, c, e, fog, density) {
    const haze = 1 - Math.exp(-density * e.z);
    if (haze > 0.01) {
      g.globalCompositeOperation = "source-atop";
      g.fillStyle = css(fog, Math.min(0.9, haze));
      g.fillRect(0, 0, c.width, c.height);
    }
    return c;
  }

  post(target, scene, k) {
    const W = target.width, H = target.height;
    const ctx = target.getContext("2d");
    const P = scene.post;

    // étalonnage par calques colorés
    for (const [mode, color, alpha] of GRADE_LAYERS[P.grade] || []) {
      ctx.globalCompositeOperation = mode;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";

    // exposition / contraste / saturation
    const filters = [];
    if (P.exposure !== 1) filters.push(`brightness(${P.exposure})`);
    if (P.contrast !== 1) filters.push(`contrast(${P.contrast})`);
    if (P.saturation !== 1) filters.push(`saturate(${P.saturation})`);
    if (GRADE_FILTER[P.grade]) filters.push(GRADE_FILTER[P.grade]);
    if (filters.length) {
      const copy = canvas(W, H);
      copy.getContext("2d").drawImage(target, 0, 0);
      ctx.filter = filters.join(" ");
      ctx.clearRect(0, 0, W, H);
      ctx.drawImage(copy, 0, 0);
      ctx.filter = "none";
    }

    // bloom : les hautes lumières bavent doucement
    if (P.bloom > 0.01) {
      const small = canvas(W / 4, H / 4);
      const g = small.getContext("2d");
      g.filter = "brightness(0.9) contrast(2.2) saturate(1.2)";
      g.drawImage(target, 0, 0, small.width, small.height);
      ctx.globalCompositeOperation = "screen";
      ctx.globalAlpha = Math.min(1, P.bloom);
      ctx.filter = `blur(${(14 * k).toFixed(1)}px)`;
      ctx.drawImage(small, 0, 0, W, H);
      ctx.filter = "none";
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    }

    // vignettage
    if (P.vignette > 0.01) {
      const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) / 2);
      v.addColorStop(0, "rgba(0,0,0,0)");
      v.addColorStop(1, `rgba(0,0,0,${Math.min(0.9, P.vignette)})`);
      ctx.fillStyle = v;
      ctx.fillRect(0, 0, W, H);
    }

    // grain
    if (P.grain > 0.005) {
      ctx.save();
      ctx.globalCompositeOperation = "overlay";
      ctx.globalAlpha = Math.min(0.5, P.grain);
      const pat = ctx.createPattern(this.noiseCanvas(), "repeat");
      ctx.scale(Math.max(1, k), Math.max(1, k));
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
  }

  drawGrid(ctx, cam) {
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1;
    for (let z = 2; z <= 60; z *= 1.35) {
      const a = cam.project(-50, 0, z), b = cam.project(50, 0, z);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    for (let x = -20; x <= 20; x += 2) {
      const a = cam.project(x, 0, 1.2), b = cam.project(x, 0, 200);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    ctx.restore();
  }

  drawHelpers(ctx, cam, hits, options, k) {
    const h = options.helpers;
    if (h.horizon) {
      ctx.save();
      ctx.setLineDash([8 * k, 6 * k]);
      ctx.strokeStyle = "rgba(167,139,250,0.9)";
      ctx.lineWidth = 1.5 * k;
      ctx.beginPath(); ctx.moveTo(0, cam.horizon); ctx.lineTo(cam.W, cam.horizon); ctx.stroke();
      ctx.fillStyle = "rgba(167,139,250,0.95)";
      ctx.font = `${12 * k}px system-ui`;
      ctx.fillText("horizon (glisser pour l'aligner sur le décor)", 10 * k, cam.horizon - 6 * k);
      ctx.restore();
    }
    const sel = hits.find((x) => x.key === options.selected);
    if (sel) {
      ctx.save();
      ctx.strokeStyle = "#a78bfa";
      ctx.lineWidth = 2 * k;
      ctx.strokeRect(sel.x - 3 * k, sel.y - 3 * k, sel.w + 6 * k, sel.h + 6 * k);
      ctx.fillStyle = "#a78bfa";
      ctx.beginPath(); ctx.arc(sel.feet.x, sel.feet.y, 4 * k, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  }
}

/**
 * Sprite à afficher pour une entité. Avec « angle automatique », on prend, parmi les vues tirées du
 * modèle 3D, celle dont l'angle est le plus proche de la rotation de l'entité ; si l'entité joue une
 * animation, l'image de cette animation la plus proche de l'instant choisi.
 */
export function spriteFor(e, asset) {
  if (!e.autoAngle || !asset) return e.sprite;
  let views = asset.sprites.filter((s) => s.angle !== undefined && s.angle !== null);
  if (!views.length) return e.sprite;
  // un style choisi (3D, anime, pixel) ; à défaut, celui de la première série
  const style = e.viewStyle || views[0].style || "3d";
  const styled = views.filter((s) => (s.style || "3d") === style);
  if (styled.length) views = styled;
  const animated = e.animation ? views.filter((s) => s.anim === e.animation) : [];
  let pool = animated.length ? animated : views.filter((s) => !s.anim);
  if (!pool.length) pool = views.filter((s) => !s.frame); // seulement des vues animées : leur première image
  if (!pool.length) return e.sprite;
  const rot = (((e.rotation || 0) % 360) + 360) % 360;
  const angDist = (a) => { const d = Math.abs(a - rot) % 360; return Math.min(d, 360 - d); };
  const best = Math.min(...pool.map((s) => angDist(s.angle)));
  let cands = pool.filter((s) => angDist(s.angle) === best);
  if (animated.length) {
    const frac = (((e.animTime || 0) / (cands[0].duration || 1)) % 1 + 1) % 1;
    cands = [cands.reduce((p, s) => (Math.abs(s.frame / s.frames - frac) < Math.abs(p.frame / p.frames - frac) ? s : p))];
  }
  return cands[0].path;
}

/** Carte de profondeur du décor, si elle correspond bien à l'image affichée. */
export function depthPath(scene, assets) {
  const a = scene.backdrop && assets[scene.backdrop];
  return a?.depth && a.depth.image === a.images?.[0] ? a.depth.path : null;
}

export function backdropPath(scene, assets) {
  const a = scene.backdrop && assets[scene.backdrop];
  return a?.images?.[0] || null;
}

function drawCover(ctx, img, W, H, bleed = 0) {
  // déborde légèrement quand on floute, pour éviter les bords clairs
  const r = Math.max((W + bleed * 4) / img.naturalWidth, (H + bleed * 4) / img.naturalHeight);
  const w = img.naturalWidth * r, h = img.naturalHeight * r;
  ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
}
