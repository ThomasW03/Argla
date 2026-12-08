// Générateur de personnages à pièces, façon RPG Maker (pièces originales dessinées en code).
//
// Un personnage = des calques empilés (corps, tête, yeux, cheveux, vêtements, accessoires), chacun
// dessiné pour 3 directions (face, côté, dos ; la droite est le côté retourné) et 3 images de marche.
// Résultat : une planche 3 × 4 au format RPG Maker (lignes face, gauche, droite, dos ; colonne du
// milieu = repos), en cases de 32 × 48 pixels, avec un contour sombre d'un pixel.

export const CELL_W = 32, CELL_H = 48;

export const CATALOG = {
  hairStyle: { label: "Coiffure", options: { court: "Courte", long: "Longue", queue: "Queue de cheval", chignon: "Chignon", herisse: "Hérissée", rase: "Rasée" } },
  top: { label: "Haut", options: { tunique: "Tunique", chemise: "Chemise", armure: "Armure", manteau: "Long manteau", robe: "Robe longue" } },
  bottom: { label: "Bas", options: { pantalon: "Pantalon", short: "Short", jupe: "Jupe" } },
  shoes: { label: "Chaussures", options: { bottes: "Bottes", chaussures: "Chaussures", pieds: "Pieds nus" } },
  hat: { label: "Couvre-chef", options: { aucun: "Aucun", chapeau: "Chapeau", bandeau: "Bandeau", capuche: "Capuche" } },
  extra: { label: "Accessoire", options: { aucun: "Aucun", cape: "Cape", lunettes: "Lunettes", sac: "Sac à dos", echarpe: "Écharpe" } },
};

export const COLORS = {
  skin: { label: "Peau", swatches: ["#f6d7c3", "#ebbf9e", "#d39a72", "#a8704c", "#7c4e33", "#523324"] },
  hair: { label: "Cheveux", swatches: ["#2b1d16", "#5a3a22", "#a8692e", "#e2c06a", "#d9d9e0", "#b0353a", "#3a5fb0", "#5b3a8c"] },
  eyes: { label: "Yeux", swatches: ["#2b3a6b", "#3d6b3a", "#6b4a2b", "#2b2b2b", "#7a2b6b"] },
  topColor: { label: "Couleur du haut", swatches: ["#3a6fd8", "#c8423a", "#3aa860", "#e0b03a", "#7a4fb8", "#e8e2d4", "#4a4a52"] },
  bottomColor: { label: "Couleur du bas", swatches: ["#3a3f52", "#5a3a22", "#2f5a3a", "#8a8a94", "#2a2a33"] },
  shoesColor: { label: "Couleur des chaussures", swatches: ["#3a2618", "#1f1f24", "#6b4a2b", "#8a2b2b"] },
  accentColor: { label: "Couleur d'accessoire", swatches: ["#c8423a", "#e0b03a", "#3a6fd8", "#2f5a3a", "#6b4a2b"] },
};

export const DEFAULTS = {
  hairStyle: "court", top: "tunique", bottom: "pantalon", shoes: "bottes", hat: "aucun", extra: "aucun",
  skin: "#ebbf9e", hair: "#5a3a22", eyes: "#2b3a6b", topColor: "#3a6fd8", bottomColor: "#3a3f52",
  shoesColor: "#3a2618", accentColor: "#c8423a",
};

// ------------------------------------------------------------- couleurs
const hex = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const toHex = (c) => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
/** Trois tons d'une couleur : clair, base, ombre. */
function tones(h) {
  const c = hex(h);
  return { hi: toHex(c.map((v) => v + (255 - v) * 0.28)), base: h, sh: toHex(c.map((v) => v * 0.7)), dk: toHex(c.map((v) => v * 0.45)) };
}

// ------------------------------------------------------------- dessin d'une case
/**
 * Dessine un personnage dans une case. dir : "face" | "side" (tourné vers la gauche) | "back".
 * frame : 0 (pied gauche en avant), 1 (repos), 2 (pied droit en avant).
 */
function drawCell(g, o, dir, frame) {
  const P = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
  const skin = tones(o.skin), hair = tones(o.hair), top = tones(o.topColor), bot = tones(o.bottomColor), shoe = tones(o.shoesColor), acc = tones(o.accentColor);
  const step = frame === 1 ? 0 : frame === 0 ? -1 : 1; // -1 : pied gauche devant, +1 : pied droit devant
  const bob = frame === 1 ? 0 : 1; // le corps descend d'un pixel au milieu du pas
  const side = dir === "side", back = dir === "back", face = dir === "face";
  const robe = o.top === "robe", coat = o.top === "manteau";

  // --- cape (derrière le corps de face / de côté)
  if (o.extra === "cape" && !back) {
    if (face) { P(9, 18 + bob, 14, 22, acc.sh); }
    else { P(17, 18 + bob, 6, 21, acc.sh); P(18, 37 + bob, 5, 3, acc.dk); }
  }
  // --- cheveux longs (derrière)
  if (o.hairStyle === "long" && !back) {
    if (face) { P(7, 8 + bob, 18, 18, hair.sh); }
    else { P(14, 8 + bob, 10, 18, hair.sh); }
  }

  // --- jambes et pieds
  const legColor = robe ? skin : (o.bottom === "short" ? skin : bot);
  const shoeTop = o.shoes === "bottes" ? 39 : 43;
  if (!side) {
    const lyL = step < 0 ? -1 : 0, lyR = step > 0 ? -1 : 0; // la jambe qui avance se lève d'un pixel
    for (const [x, ly] of [[12, lyL], [17, lyR]]) {
      P(x, 32 + bob + ly, 4, 13 - bob, legColor.base);
      P(x + 3, 32 + bob + ly, 1, 13 - bob, legColor.sh);
      if (o.bottom === "short" && !robe) P(x, 32 + bob + ly, 4, 4, bot.base);
      if (o.shoes !== "pieds") { P(x, shoeTop + ly, 4, 47 - shoeTop - 1, shoe.base); P(x, 45 + ly, 4, 1, shoe.dk); }
      else P(x, 45 + ly, 4, 1, skin.sh);
    }
  } else {
    // de côté : les deux jambes se croisent ; la jambe avant est décalée vers la gauche (le regard)
    const front = step === 0 ? 0 : 2, backOff = -front;
    for (const [dx, tone] of [[backOff, "sh"], [-backOff, "base"]]) {
      P(14 - dx, 32 + bob, 4, 13 - bob, legColor[tone]);
      if (o.bottom === "short" && !robe) P(14 - dx, 32 + bob, 4, 4, bot[tone]);
      if (o.shoes !== "pieds") { P(13 - dx, shoeTop, 5, 46 - shoeTop, shoe[tone === "sh" ? "sh" : "base"]); P(12 - dx, 45, 6, 1, shoe.dk); }
    }
  }

  // --- bras (derrière le torse de côté : le bras arrière)
  const armSwing = step * 2;
  const sleeveLong = o.top !== "tunique" && !(robe && false);
  if (side) { P(16 + armSwing, 20 + bob, 3, 10, sleeveLong ? top.sh : skin.sh); }

  // --- torse
  if (face || back) {
    P(10, 18 + bob, 12, 15, top.base);
    P(10, 18 + bob, 12, 1, top.hi);
    P(20, 19 + bob, 2, 14, top.sh);
    if (o.top === "chemise" && face) { P(15, 19 + bob, 2, 3, "#f2efe8"); for (let y = 22; y < 31; y += 3) P(15, y + bob, 1, 1, top.dk); }
    if (o.top === "armure") { P(10, 18 + bob, 12, 2, top.hi); P(8, 18 + bob, 4, 3, top.hi); P(20, 18 + bob, 4, 3, top.sh); if (face) P(14, 23 + bob, 4, 4, top.hi); }
    if (o.top === "tunique" || o.top === "chemise") P(10, 30 + bob, 12, 1, top.dk); // ceinture
  } else {
    P(12, 18 + bob, 8, 15, top.base);
    P(12, 18 + bob, 8, 1, top.hi);
    P(18, 19 + bob, 2, 14, top.sh);
    if (o.top === "armure") { P(11, 18 + bob, 5, 3, top.hi); }
  }
  // robe / manteau : jupe longue
  if (robe || coat) {
    const bottom = robe ? 45 : 41, color = robe ? top : top;
    if (face || back) { P(9, 31 + bob, 14, bottom - 31 - bob, color.base); P(20, 31 + bob, 3, bottom - 31 - bob, color.sh); if (coat && face) P(15, 31 + bob, 2, bottom - 31, color.dk); }
    else { P(11, 31 + bob, 10, bottom - 31 - bob, color.base); P(18, 31 + bob, 3, bottom - 31 - bob, color.sh); }
  }
  if (o.bottom === "jupe" && !robe && !coat) {
    if (face || back) { P(10, 31 + bob, 12, 7, bot.base); P(19, 31 + bob, 3, 7, bot.sh); }
    else { P(12, 31 + bob, 9, 7, bot.base); }
  }

  // --- bras (devant)
  if (face || back) {
    const sl = o.top === "tunique" ? 5 : 10; // longueur de manche
    for (const [x, sw] of [[8, -step], [22, step]]) {
      P(x, 19 + bob + sw, 2, 11, skin.base);
      P(x, 19 + bob + sw, 2, sl, top.base);
      P(x + 1, 19 + bob + sw, 1, sl, top.sh);
      P(x, 29 + bob + sw, 2, 2, skin.sh);
    }
  } else {
    P(14 - armSwing, 20 + bob, 3, 10, sleeveLong ? top.base : skin.base);
    if (!sleeveLong) P(14 - armSwing, 20 + bob, 3, 4, top.base);
    P(14 - armSwing, 29 + bob, 3, 2, skin.base);
  }

  // --- écharpe / sac
  if (o.extra === "echarpe") { if (side) { P(12, 17 + bob, 8, 3, acc.base); P(18, 19 + bob, 3, 6, acc.sh); } else { P(10, 17 + bob, 12, 3, acc.base); if (face) P(17, 19 + bob, 3, 6, acc.sh); } }
  if (o.extra === "sac") { if (back) { P(11, 20 + bob, 10, 10, acc.base); P(11, 20 + bob, 10, 1, acc.hi); } else if (side) { P(19, 20 + bob, 4, 10, acc.sh); } else { P(9, 19 + bob, 1, 10, acc.dk); P(22, 19 + bob, 1, 10, acc.dk); } }

  // --- tête
  const hy = 3 + bob;
  const hx = side ? 8 : 8;
  P(hx + 1, hy + 1, 14, 14, skin.base);
  P(hx, hy + 3, 16, 10, skin.base);
  P(hx + 13, hy + 3, 3, 10, skin.sh);
  P(14, 17 + bob, 4, 2, skin.sh); // cou
  if (side) { P(hx - 1, hy + 9, 2, 2, skin.base); } // nez
  // yeux
  if (face) {
    for (const ex of [11, 19]) { P(ex, hy + 8, 2, 3, o.eyes); P(ex, hy + 8, 1, 1, "#ffffff"); }
    P(15, hy + 12, 2, 1, skin.dk);
  } else if (side) {
    P(hx + 2, hy + 8, 2, 3, o.eyes); P(hx + 2, hy + 8, 1, 1, "#ffffff");
  }
  if (o.extra === "lunettes" && !back) {
    if (face) { P(10, hy + 7, 5, 1, "#1d1d22"); P(18, hy + 7, 5, 1, "#1d1d22"); P(15, hy + 8, 3, 1, "#1d1d22"); }
    else P(hx + 1, hy + 7, 5, 1, "#1d1d22");
  }

  // --- cheveux (devant)
  if (o.hairStyle !== "rase") {
    P(hx + 1, hy, 14, 4, hair.base);
    P(hx, hy + 2, 16, 3, hair.base);
    P(hx + 2, hy, 9, 1, hair.hi);
    if (back) { P(hx, hy, 16, 13, hair.base); P(hx + 12, hy + 2, 4, 11, hair.sh); }
    else if (side) { P(hx + 6, hy + 2, 10, 8, hair.base); P(hx + 13, hy + 3, 3, 8, hair.sh); P(hx, hy + 2, 3, 3, hair.base); }
    else { P(hx, hy + 3, 3, 6, hair.base); P(hx + 13, hy + 3, 3, 6, hair.sh); P(hx + 4, hy + 4, 3, 2, hair.base); P(hx + 9, hy + 4, 4, 1, hair.base); }
  } else {
    P(hx + 1, hy, 14, 3, hair.sh);
  }
  if (o.hairStyle === "herisse") { for (let k = 0; k < 5; k++) P(hx + 1 + k * 3, hy - 2 - (k % 2), 2, 3, hair.base); }
  if (o.hairStyle === "chignon") { if (side) P(hx + 13, hy - 1, 5, 5, hair.base); else P(hx + 5, hy - 3, 6, 4, hair.base); }
  if (o.hairStyle === "queue") { if (side) { P(hx + 15, hy + 3, 3, 12, hair.base); P(hx + 16, hy + 12, 2, 4, hair.sh); } else if (back) { P(hx + 6, hy + 10, 4, 10, hair.sh); } }
  if (o.hairStyle === "long") { if (back) P(hx - 1, hy + 4, 18, 22, hair.base); else if (face) { P(hx - 1, hy + 4, 3, 16, hair.base); P(hx + 14, hy + 4, 3, 16, hair.sh); } else P(hx + 12, hy + 4, 5, 18, hair.base); }

  // --- couvre-chef
  if (o.hat === "chapeau") { P(hx - 3, hy + 2, 22, 2, acc.sh); P(hx + 2, hy - 4, 12, 7, acc.base); P(hx + 2, hy - 4, 12, 1, acc.hi); P(hx + 2, hy + 1, 12, 1, acc.dk); }
  if (o.hat === "bandeau") { P(hx, hy + 3, 16, 2, acc.base); if (back || side) P(side ? hx + 15 : hx + 9, hy + 4, 3, 5, acc.sh); }
  if (o.hat === "capuche") { if (back) P(hx - 1, hy - 1, 18, 17, acc.base); else if (side) { P(hx + 4, hy - 1, 13, 16, acc.base); P(hx + 2, hy - 1, 4, 3, acc.base); } else { P(hx - 1, hy - 1, 18, 4, acc.base); P(hx - 1, hy, 3, 15, acc.base); P(hx + 14, hy, 3, 15, acc.sh); } }

  // --- cape (devant, vue de dos)
  if (o.extra === "cape" && back) { P(9, 18 + bob, 14, 23, acc.base); P(20, 18 + bob, 3, 23, acc.sh); P(9, 18 + bob, 14, 1, acc.hi); }
}

/** Contour sombre d'un pixel autour de la silhouette. */
function outline(g) {
  const d = g.getImageData(0, 0, CELL_W, CELL_H);
  const a = (x, y) => x >= 0 && y >= 0 && x < CELL_W && y < CELL_H && d.data[(y * CELL_W + x) * 4 + 3] > 0;
  const out = [];
  for (let y = 0; y < CELL_H; y++) for (let x = 0; x < CELL_W; x++) {
    if (a(x, y)) continue;
    if (a(x - 1, y) || a(x + 1, y) || a(x, y - 1) || a(x, y + 1)) out.push([x, y]);
  }
  g.fillStyle = "#1b1420";
  for (const [x, y] of out) g.fillRect(x, y, 1, 1);
}

/** Une case complète (personnage + contour). */
export function renderCell(options, dir, frame) {
  const o = { ...DEFAULTS, ...options };
  const c = document.createElement("canvas");
  c.width = CELL_W; c.height = CELL_H;
  const g = c.getContext("2d", { willReadFrequently: true });
  drawCell(g, o, dir === "droite" ? "side" : dir === "gauche" ? "side" : dir === "dos" ? "back" : "face", frame);
  outline(g);
  if (dir === "droite") {
    const m = document.createElement("canvas");
    m.width = CELL_W; m.height = CELL_H;
    const mg = m.getContext("2d");
    mg.translate(CELL_W, 0); mg.scale(-1, 1);
    mg.drawImage(c, 0, 0);
    return m;
  }
  return c;
}

/** Planche 3 × 4 au format RPG Maker : lignes face, gauche, droite, dos ; colonnes images 0, 1 (repos), 2. */
export function renderSheet(options) {
  const sheet = document.createElement("canvas");
  sheet.width = CELL_W * 3; sheet.height = CELL_H * 4;
  const g = sheet.getContext("2d");
  ["face", "gauche", "droite", "dos"].forEach((dir, r) => {
    for (let f = 0; f < 3; f++) g.drawImage(renderCell(options, dir, f), f * CELL_W, r * CELL_H);
  });
  return sheet;
}

/** Tirage au hasard d'une tenue complète. */
export function randomOptions(rand = Math.random) {
  const pick = (obj) => { const k = Object.keys(obj); return k[Math.floor(rand() * k.length)]; };
  const o = {};
  for (const [k, v] of Object.entries(CATALOG)) o[k] = pick(v.options);
  for (const [k, v] of Object.entries(COLORS)) o[k] = v.swatches[Math.floor(rand() * v.swatches.length)];
  if (rand() < 0.5) o.hat = "aucun";
  if (rand() < 0.4) o.extra = "aucun";
  return o;
}
