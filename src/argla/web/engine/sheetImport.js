// Import de planches de sprites (grille d'images : une ligne par direction, une colonne par image).
//
// Préréglages :
//  - RPG Maker MV/MZ, un personnage : 3 colonnes × 4 lignes (face, gauche, droite, dos),
//    colonne du milieu = repos, cycle de marche 1-2-1-0.
//  - RPG Maker MV/MZ, planche de 8 personnages : 12 × 8 cases, 4 × 2 personnages.
//  - LPC (Liberated Pixel Cup), marche : 9 colonnes × 4 lignes (dos, gauche, face, droite),
//    image 0 = repos, marche 1 à 8.
//  - Grille libre.
// Chaque case devient un sprite de l'asset avec son angle et son image d'animation, recadré avec la
// même boîte pour toute la planche (pas de saut d'échelle d'une image à l'autre).

export const DIRS = { 0: "face", 90: "droite", 180: "dos", 270: "gauche", 45: "3/4 droite", 315: "3/4 gauche", 135: "3/4 dos droite", 225: "3/4 dos gauche" };

export const PRESETS = {
  rpgm1: { label: "RPG Maker MV/MZ — un personnage (3 × 4)", cols: 3, rows: 4, blocksX: 1, blocksY: 1, dirs: [0, 270, 90, 180], order: "1,2,1,0", rest: 1, style: "pixel", fps: 6 },
  rpgm8: { label: "RPG Maker MV/MZ — 8 personnages (12 × 8)", cols: 12, rows: 8, blocksX: 4, blocksY: 2, dirs: [0, 270, 90, 180], order: "1,2,1,0", rest: 1, style: "pixel", fps: 6 },
  lpc: { label: "LPC — marche (9 × 4)", cols: 9, rows: 4, blocksX: 1, blocksY: 1, dirs: [180, 270, 0, 90], order: "1,2,3,4,5,6,7,8", rest: 0, style: "pixel", fps: 10 },
  libre: { label: "Grille libre", cols: 4, rows: 4, blocksX: 1, blocksY: 1, dirs: [0, 270, 90, 180], order: "", rest: -1, style: "anime", fps: 8 },
};

/** Cases (x, y, w, h en pixels de l'image) du bloc choisi : cells[ligne][colonne]. */
export function gridCells(imgW, imgH, o) {
  const cw = imgW / o.cols, ch = imgH / o.rows;
  const perX = o.cols / o.blocksX, perY = o.rows / o.blocksY;
  const bx = o.block % o.blocksX, by = Math.floor(o.block / o.blocksX);
  const cells = [];
  for (let r = 0; r < perY; r++) {
    const row = [];
    for (let c = 0; c < perX; c++) row.push({ x: Math.round((bx * perX + c) * cw), y: Math.round((by * perY + r) * ch), w: Math.round(cw), h: Math.round(ch) });
    cells.push(row);
  }
  return cells;
}

/** « 1,2,1,0 » -> [1,2,1,0] ; vide -> toutes les colonnes dans l'ordre. */
export function parseOrder(text, count) {
  const list = String(text || "").split(/[,\s]+/).filter(Boolean).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < count);
  return list.length ? list : Array.from({ length: count }, (_, i) => i);
}

/**
 * Prépare les sprites à importer : [{ canvas, angle, anim, frame, frames, label }].
 * `pixels` : ImageData de toute la planche ; `key` : couleur rendue transparente (ou null).
 */
export function sliceSheet(pixels, o) {
  const cells = gridCells(pixels.width, pixels.height, o);
  const keyTol = 6;
  const alphaAt = (x, y) => {
    const i = (y * pixels.width + x) * 4, d = pixels.data;
    if (d[i + 3] < 16) return 0;
    if (o.key && Math.abs(d[i] - o.key[0]) <= keyTol && Math.abs(d[i + 1] - o.key[1]) <= keyTol && Math.abs(d[i + 2] - o.key[2]) <= keyTol) return 0;
    return 1;
  };
  // boîte commune (en coordonnées de case) : réunion des parties visibles de toutes les cases utilisées
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (const row of cells) for (const c of row) {
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) {
      if (alphaAt(c.x + x, c.y + y)) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    }
  }
  if (x1 < 0) return [];
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, scale = Math.max(1, o.scale || 1);
  const cut = (c) => {
    const can = document.createElement("canvas");
    can.width = bw * scale; can.height = bh * scale;
    const g = can.getContext("2d");
    const img = g.createImageData(bw, bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const sx = c.x + x0 + x, sy = c.y + y0 + y, si = (sy * pixels.width + sx) * 4, di = (y * bw + x) * 4;
      if (sx >= pixels.width || sy >= pixels.height || !alphaAt(sx, sy)) continue;
      img.data.set(pixels.data.subarray(si, si + 4), di);
    }
    if (scale === 1) { g.putImageData(img, 0, 0); return can; }
    const small = document.createElement("canvas");
    small.width = bw; small.height = bh;
    small.getContext("2d").putImageData(img, 0, 0);
    g.imageSmoothingEnabled = o.style !== "pixel";
    g.drawImage(small, 0, 0, can.width, can.height);
    return can;
  };
  const out = [];
  cells.forEach((row, r) => {
    const angle = o.dirs[r];
    if (angle === undefined || angle === null || angle === "") return; // ligne ignorée
    const name = DIRS[angle] ?? `${angle}°`;
    const order = parseOrder(o.order, row.length);
    if (o.rest >= 0 && o.rest < row.length) {
      out.push({ canvas: cut(row[o.rest]), angle: +angle, anim: null, label: `repos · ${name}` });
    }
    if (o.anim) order.forEach((col, f) => out.push({
      canvas: cut(row[col]), angle: +angle, anim: o.anim, frame: f, frames: order.length,
      duration: order.length / Math.max(1, o.fps), label: `${o.anim} ${f + 1}/${order.length} · ${name}`,
    }));
  });
  return out;
}
