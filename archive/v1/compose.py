"""Compositeur de scènes 2D.

Une composition est une pile de calques sur un décor :

    {"width": 1536, "height": 1024, "background": "assets/port-1.png",
     "layers": [{"key": "elena", "ref": "elena", "sprite": "assets/elena-sprite-1.png",
                 "x": 0.3, "y": 0.92, "scale": 0.7, "flip": false, "z": 2}]}

x, y sont normalisés (0..1) et désignent le point d'appui du calque (milieu du bas,
les pieds) ; scale est la hauteur du calque en fraction de la hauteur de l'image.
Le même calcul sert à l'éditeur web et au rendu Pillow, donc ce qu'on voit est ce
qu'on exporte. L'état de la composition décrit aussi la scène sans ambiguïté, ce
qui servira au sens inverse (scène -> texte).
"""

from __future__ import annotations

import difflib
import io
import json
import zipfile
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageOps

from .schema import Note
from .vault import Vault

W, H = 1536, 1024
POSITIONS = {"gauche": 0.2, "centre-gauche": 0.36, "centre": 0.5, "centre-droite": 0.64, "droite": 0.8}
DEPTHS = {"premier plan": (0.97, 1.0, 3), "milieu": (0.86, 0.78, 2), "arrière-plan": (0.72, 0.5, 1)}  # y, facteur d'échelle, z


def _camera_scale(camera: str) -> float:
    c = (camera or "").lower()
    if "gros plan" in c or "très rapproché" in c:
        return 1.25
    if "rapproché" in c or "américain" in c:
        return 0.95
    if "large" in c or "ensemble" in c or "général" in c:
        return 0.5
    return 0.72  # plan moyen


def best_sprite(note: Note, expression: str = "", pose: str = "") -> str | None:
    sprites = note.data.get("sprites") or []
    if not sprites:
        return None
    want = f"{expression} {pose}".lower()

    def score(s: dict) -> float:
        return difflib.SequenceMatcher(None, want, f"{s.get('expression', '')} {s.get('pose', '')}".lower()).ratio()

    return max(sprites, key=score)["path"]


def auto_layout(scene: Note, vault: Vault) -> dict[str, Any]:
    d = scene.data
    place = vault.get(d.get("place_id") or "") if d.get("place_id") else None
    base = _camera_scale(d.get("camera", ""))
    layers: list[dict[str, Any]] = []
    chars = d.get("characters", [])
    used_x: list[float] = []

    for i, c in enumerate(chars):
        ch = vault.get(c["character_id"])
        if not ch:
            continue
        x = POSITIONS.get(c.get("position", ""), (i + 1) / (len(chars) + 1))
        while any(abs(x - u) < 0.12 for u in used_x):  # éviter les superpositions exactes
            x = min(0.9, x + 0.13) if x < 0.5 else max(0.1, x - 0.13)
            if 0.1 >= x or x >= 0.9:
                break
        used_x.append(x)
        y, factor, z = DEPTHS.get(c.get("depth", ""), DEPTHS["milieu"])
        facing = c.get("facing") or ("droite" if x < 0.5 else "gauche")
        layers.append({
            "key": ch.id, "ref": ch.id, "sprite": best_sprite(ch, c.get("expression", ""), c.get("pose", "")),
            "x": round(x, 3), "y": y, "scale": round(base * factor, 3),
            # convention : un sprite est dessiné regardant vers la droite (ou de face).
            "flip": facing == "gauche", "z": z,
        })

    for j, oid in enumerate(d.get("object_ids", [])):
        obj = vault.get(oid)
        if not obj:
            continue
        holder = next((l for l in layers for c in chars
                       if c["character_id"] == l["ref"] and obj.name.lower().split()[-1] in (c.get("action") or "").lower()), None)
        x = holder["x"] + (0.08 if not holder["flip"] else -0.08) if holder else 0.5 + 0.1 * j
        y = holder["y"] - holder["scale"] * 0.45 if holder else 0.95
        layers.append({"key": obj.id, "ref": obj.id, "sprite": best_sprite(obj), "x": round(x, 3), "y": round(y, 3),
                       "scale": round(base * 0.22, 3), "flip": False, "z": (holder["z"] + 1) if holder else 4})

    return {
        "width": W, "height": H,
        "background": place.images[0] if place and place.images else None,
        "layers": layers,
    }


def get_composition(scene: Note, vault: Vault) -> dict[str, Any]:
    comp = scene.data.get("composition")
    if not comp:
        return auto_layout(scene, vault)
    # rafraîchir les sprites manquants (générés après la composition)
    for layer in comp.get("layers", []):
        if not layer.get("sprite"):
            ref = vault.get(layer["ref"])
            if ref:
                layer["sprite"] = best_sprite(ref)
    return comp


def _placeholder_layer(name: str, h: int) -> Image.Image:
    w = max(40, h // 3)
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, w - 1, h - 1], 12, outline=(255, 255, 255, 200), width=3, fill=(255, 255, 255, 40))
    d.text((w // 2, h // 2), name, fill="white", anchor="mm")
    return img


def render(comp: dict[str, Any], vault: Vault) -> Image.Image:
    w, h = comp.get("width", W), comp.get("height", H)
    bg_path = vault.root / comp["background"] if comp.get("background") else None
    if bg_path and bg_path.exists():
        canvas = ImageOps.fit(Image.open(bg_path).convert("RGBA"), (w, h))
    else:
        canvas = Image.new("RGBA", (w, h), (40, 40, 48, 255))
    for layer in sorted(comp.get("layers", []), key=lambda l: l.get("z", 0)):
        lh = max(8, int(layer["scale"] * h))
        path = vault.root / layer["sprite"] if layer.get("sprite") else None
        if path and path.exists():
            sprite = Image.open(path).convert("RGBA")
            sprite = sprite.resize((max(1, int(sprite.width * lh / sprite.height)), lh), Image.LANCZOS)
        else:
            sprite = _placeholder_layer(layer.get("ref", "?"), lh)
        if layer.get("flip"):
            sprite = ImageOps.mirror(sprite)
        left = int(layer["x"] * w - sprite.width / 2)
        top = int(layer["y"] * h - sprite.height)
        layer_img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        layer_img.paste(sprite, (left, top))  # accepte les calques qui dépassent du cadre
        canvas.alpha_composite(layer_img)
    return canvas.convert("RGB")


def save_render(scene: Note, vault: Vault, comp: dict[str, Any]) -> str:
    img = render(comp, vault)
    rel = f"assets/{scene.id}-composition.png"
    img.save(vault.root / rel, "PNG")
    if rel not in scene.images:
        scene.images.insert(0, rel)
    scene.data["composition"] = comp
    vault.save(scene)
    return rel


def export_zip(scene: Note, vault: Vault) -> bytes:
    """Paquet réutilisable : scene.json + toutes les images utilisées."""
    comp = get_composition(scene, vault)
    files = {p for p in [comp.get("background"), *(l.get("sprite") for l in comp["layers"]), *scene.images] if p}
    manifest = {
        "id": scene.id, "title": scene.name, "summary": scene.data.get("summary", ""),
        "composition": comp,
        "entities": {l["ref"]: (vault.get(l["ref"]).model_dump() if vault.get(l["ref"]) else None) for l in comp["layers"]},
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("scene.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        for f in files:
            p = vault.root / f
            if p.exists():
                z.write(p, f)
    return buf.getvalue()
