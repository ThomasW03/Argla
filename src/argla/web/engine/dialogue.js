// Dialogues dessinés sur l'image : boîte de visual novel (façon Ren'Py : nom du personnage +
// texte en bas de l'image) ou bulle de bande dessinée au-dessus de la tête de celui qui parle.
// `hits` : boîtes des entités à l'écran (renvoyées par le rendu 2D), pour placer les bulles.

export const DIALOGUE_STYLES = { vn: "Boîte de dialogue (visual novel)", bulle: "Bulle (bande dessinée)" };

function wrap(ctx, text, maxW) {
  const lines = [];
  for (const para of String(text).split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxW && line) { lines.push(line); line = word; } else line = test;
    }
    lines.push(line);
  }
  return lines;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Dessine les répliques `lines` ({ who, text }) sur le canevas.
 * names : clé d'entité -> nom affiché ; progress : 0..1, part du texte déjà « tapée » (effet machine à écrire).
 */
export function drawDialogue(canvas, lines, { style = "vn", hits = [], names = {}, progress = 1 } = {}) {
  if (!lines.length) return;
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height, k = W / 1536;
  ctx.save();
  for (const l of lines) {
    const full = String(l.text || "");
    const text = progress < 1 ? full.slice(0, Math.ceil(full.length * progress)) : full;
    const name = l.who ? names[l.who] || "" : "";
    const hit = l.who && hits.find((h) => h.key === l.who);
    if (style === "bulle" && hit) {
      const fs = 30 * k;
      ctx.font = `600 ${fs}px system-ui, "Segoe UI", sans-serif`;
      const rows = wrap(ctx, text, 420 * k);
      const w = Math.max(...rows.map((r) => ctx.measureText(r).width), 60 * k) + 36 * k;
      const h = rows.length * fs * 1.3 + 26 * k;
      const cx = Math.min(W - w / 2 - 10 * k, Math.max(w / 2 + 10 * k, hit.x + hit.w / 2));
      const y = Math.max(10 * k, hit.y - h - 34 * k);
      ctx.fillStyle = "rgba(255,255,255,0.96)";
      ctx.strokeStyle = "#111";
      ctx.lineWidth = 3 * k;
      roundRect(ctx, cx - w / 2, y, w, h, 22 * k);
      ctx.fill(); ctx.stroke();
      // pointe vers la tête
      const tipX = hit.x + hit.w / 2, tipY = Math.min(hit.y - 4 * k, y + h + 30 * k);
      ctx.beginPath();
      ctx.moveTo(cx - 16 * k, y + h - 2 * k); ctx.lineTo(tipX, tipY); ctx.lineTo(cx + 16 * k, y + h - 2 * k);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,0.96)";
      ctx.fillRect(cx - 14 * k, y + h - 5 * k, 28 * k, 6 * k);
      ctx.fillStyle = "#111";
      ctx.textBaseline = "top";
      rows.forEach((r, i) => ctx.fillText(r, cx - w / 2 + 18 * k, y + 13 * k + i * fs * 1.3));
      continue;
    }
    // boîte de visual novel : bande semi-opaque en bas, nom dans un cartouche
    const fs = 34 * k, pad = 28 * k;
    ctx.font = `${fs}px system-ui, "Segoe UI", sans-serif`;
    const boxW = W * 0.86, boxX = (W - boxW) / 2;
    const rows = wrap(ctx, text, boxW - pad * 2);
    const boxH = Math.max(150 * k, rows.length * fs * 1.35 + pad * 2);
    const boxY = H - boxH - 26 * k;
    ctx.fillStyle = "rgba(14,14,22,0.82)";
    roundRect(ctx, boxX, boxY, boxW, boxH, 18 * k);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.lineWidth = 2 * k;
    ctx.stroke();
    if (name) {
      ctx.font = `700 ${fs * 0.9}px system-ui, "Segoe UI", sans-serif`;
      const nw = ctx.measureText(name).width + 40 * k;
      ctx.fillStyle = "#a78bfa";
      roundRect(ctx, boxX + 24 * k, boxY - 30 * k, nw, 54 * k, 12 * k);
      ctx.fill();
      ctx.fillStyle = "#141418";
      ctx.textBaseline = "middle";
      ctx.fillText(name, boxX + 44 * k, boxY - 3 * k);
      ctx.font = `${fs}px system-ui, "Segoe UI", sans-serif`;
    }
    ctx.fillStyle = "#f4f2fa";
    ctx.textBaseline = "top";
    rows.forEach((r, i) => ctx.fillText(r, boxX + pad, boxY + pad + (name ? 8 * k : 0) + i * fs * 1.35));
  }
  ctx.restore();
}
