"""Fabrication des briques du moteur par l'IA : sprites détourés, décors, rendu final.

Fournisseurs :
- placeholder : images locales (Pillow), sans clé, pour développer le moteur.
- openai      : gpt-image (OPENAI_API_KEY) ; sprites directement sur fond transparent.
- gemini      : Gemini image (GEMINI_API_KEY / GOOGLE_API_KEY).
"""

from __future__ import annotations

import base64
import hashlib
import io
import math
import os
import re
from pathlib import Path
from typing import Any

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

from .store import Store

# --------------------------------------------------------------------------- #
# Fournisseurs
# --------------------------------------------------------------------------- #


def _openai(prompt: str, refs: list[Path], size: str, transparent: bool) -> bytes:
    from openai import OpenAI

    client = OpenAI()
    model = os.environ.get("ARGLA_OPENAI_IMAGE_MODEL", "gpt-image-1")
    extra = {"background": "transparent", "output_format": "png"} if transparent else {}
    if refs:
        files = [open(r, "rb") for r in refs]
        try:
            res = client.images.edit(model=model, image=files, prompt=prompt, size=size, **extra)
        finally:
            for f in files:
                f.close()
    else:
        res = client.images.generate(model=model, prompt=prompt, size=size, **extra)
    return base64.b64decode(res.data[0].b64_json)


def _gemini(prompt: str, refs: list[Path]) -> bytes:
    from google import genai

    client = genai.Client()
    model = os.environ.get("ARGLA_GEMINI_IMAGE_MODEL", "gemini-2.5-flash-image")
    res = client.models.generate_content(model=model, contents=[prompt] + [Image.open(r) for r in refs])
    for part in res.candidates[0].content.parts:
        if getattr(part, "inline_data", None) and part.inline_data.data:
            return part.inline_data.data
    raise RuntimeError("Gemini n'a renvoyé aucune image.")


def _call(provider: str, prompt: str, refs: list[Path], size: str, transparent: bool = False) -> Image.Image:
    if provider == "openai":
        data = _openai(prompt, refs, size, transparent)
    elif provider == "gemini":
        data = _gemini(prompt, refs)
    else:
        raise ValueError(f"fournisseur inconnu : {provider}")
    return Image.open(io.BytesIO(data))


# --------------------------------------------------------------------------- #
# Images de développement (sans IA)
# --------------------------------------------------------------------------- #


def _palette(seed: str) -> tuple[int, ...]:
    return tuple(hashlib.md5(seed.encode()).digest())


def _lerp(a, b, t):
    return tuple(int(x + (y - x) * t) for x, y in zip(a, b))


def placeholder_backdrop(asset: dict[str, Any], w: int = 1536, h: int = 1024) -> Image.Image:
    """Décor procédural : ciel, soleil, collines en perspective atmosphérique, sol. Horizon à 50 %."""
    p = _palette(asset["id"])
    sky_top, sky_low = (30 + p[0] // 6, 50 + p[1] // 6, 90 + p[2] // 4), (240, 190 + p[3] // 8, 150 + p[4] // 6)
    ground_far, ground_near = (110 + p[5] // 5, 100 + p[6] // 6, 80), (45 + p[7] // 8, 40, 35)
    img = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(img)
    hz = h // 2
    for y in range(hz):
        d.line([(0, y), (w, y)], fill=_lerp(sky_top, sky_low, (y / hz) ** 1.6))
    for y in range(hz, h):
        d.line([(0, y), (w, y)], fill=_lerp(ground_far, ground_near, ((y - hz) / (h - hz)) ** 0.7))
    glow = Image.new("L", (w, h), 0)
    sx = int(w * (0.25 + (p[8] / 255) * 0.5))
    ImageDraw.Draw(glow).ellipse([sx - 60, hz - 160, sx + 60, hz - 40], fill=255)
    img.paste(Image.new("RGB", (w, h), (255, 236, 200)), (0, 0), glow.filter(ImageFilter.GaussianBlur(70)))
    img.paste(Image.new("RGB", (w, h), (255, 245, 225)), (0, 0), glow.filter(ImageFilter.GaussianBlur(8)))
    for layer in range(3):  # collines, des plus lointaines aux plus proches
        t = layer / 2
        color = _lerp(_lerp(sky_low, sky_top, 0.25), _lerp(ground_far, (20, 25, 30), 0.5), t)
        amp, base = 40 + 30 * layer, hz - 30 + layer * 22
        pts = [(0, hz + 5)]
        for x in range(0, w + 32, 32):
            y = base - amp * (0.5 + 0.5 * math.sin(x / (180 - 40 * layer) + p[9 + layer])) * (0.6 + 0.4 * math.sin(x / 97 + layer))
            pts.append((x, y))
        pts.append((w, hz + 5))
        d.polygon(pts, fill=color)
    # premier plan : rochers et pierre dressée posés sur le sol (taille selon la distance)
    for k, (fx, fy, kind) in enumerate([(0.18, 0.74, "rock"), (0.78, 0.66, "stone"), (0.6, 0.86, "rock"), (0.36, 0.6, "rock")]):
        base_y = int(h * fy)
        s = (base_y - hz) / (h - hz)  # 0 à l'horizon, 1 en bas de l'image
        cx = int(w * (fx + (p[12 + k] / 255 - 0.5) * 0.06))
        rw, rh = (int(240 * s), int(150 * s)) if kind == "rock" else (int(120 * s), int(330 * s))
        layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        ld = ImageDraw.Draw(layer)
        ld.ellipse([cx - rw * 1.1, base_y - rh * 0.12, cx + rw * 1.1, base_y + rh * 0.12], fill=(0, 0, 0, 90))
        pts = []
        for i in range(28):
            a = math.pi + i / 27 * math.pi
            rr = 1 + 0.07 * math.sin(i * 1.7 + k) + 0.04 * math.sin(i * 4.1)
            pts.append((cx + math.cos(a) * rw * rr, base_y + math.sin(a) * rh * rr * (1.6 if kind == "rock" else 1)))
        pts.append((cx + rw, base_y))
        pts.append((cx - rw, base_y))
        dark, light = (58 + p[k] // 10, 56, 60), (150 + p[k] // 8, 145, 140)
        ld.polygon(pts, fill=dark + (255,))
        # face éclairée côté soleil
        ld.polygon([(x * 0.9 + (cx - rw * 0.25) * 0.1, y + rh * 0.06) for x, y in pts[:16]] + [(cx - rw * 0.15, base_y - rh * 0.15)], fill=light + (255,))
        layer = layer.filter(ImageFilter.GaussianBlur(1.2))
        img.paste(layer, (0, 0), layer)
    return img


def placeholder_sprite(asset: dict[str, Any], expression: str = "") -> Image.Image:
    """Silhouette détourée, avec un modelé simple pour voir l'éclairage du moteur."""
    p = _palette(asset["id"])
    body = (60 + p[0] // 2, 60 + p[1] // 2, 60 + p[2] // 2)
    w, h = 400, 820
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if asset["type"] == "objet":
        img = Image.new("RGBA", (300, 300), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        d.ellipse([20, 20, 280, 280], fill=(180, 140, 70, 255), outline=(90, 60, 30, 255), width=10)
        d.ellipse([60, 60, 240, 240], fill=(235, 225, 200, 255))
        d.polygon([(150, 70), (170, 150), (150, 230), (130, 150)], fill=(170, 40, 40, 255))
        return img
    skin, dark = (225, 190, 160), tuple(c // 2 for c in body)
    d.ellipse([150, 20, 250, 130], fill=skin + (255,))
    d.pieslice([140, 5, 260, 120], 180, 360, fill=(50 + p[3] // 4, 35, 25, 255))
    d.polygon([(130, 150), (270, 150), (300, 470), (100, 470)], fill=body + (255,))
    d.polygon([(130, 155), (105, 160), (80, 420), (110, 425)], fill=body + (255,))
    d.polygon([(270, 155), (295, 160), (320, 420), (290, 425)], fill=body + (255,))
    d.rectangle([125, 470, 190, 790], fill=dark + (255,))
    d.rectangle([210, 470, 275, 790], fill=dark + (255,))
    d.rounded_rectangle([115, 780, 195, 815], 10, fill=(30, 25, 20, 255))
    d.rounded_rectangle([205, 780, 285, 815], 10, fill=(30, 25, 20, 255))
    d.ellipse([178, 68, 190, 80], fill=(30, 30, 30, 255))
    d.ellipse([210, 68, 222, 80], fill=(30, 30, 30, 255))
    sad = any(k in expression.lower() for k in ("triste", "inquiet", "peur", "grave"))
    d.arc([185, 92, 215, 112] if not sad else [185, 102, 215, 120], 20 if not sad else 200, 160 if not sad else 340, fill=(90, 40, 40, 255), width=3)
    try:
        font = ImageFont.truetype("arial.ttf", 20)
    except OSError:
        font = ImageFont.load_default()
    d.text((200, 320), asset["name"], fill=(255, 255, 255, 230), font=font, anchor="mm")
    return img


# --------------------------------------------------------------------------- #
# Détourage
# --------------------------------------------------------------------------- #


def remove_background(img: Image.Image, tolerance: int = 38) -> Image.Image:
    """Détoure un sujet posé sur un fond uni (remplissage depuis les bords), puis recadre."""
    img = img.convert("RGBA")
    if img.getextrema()[3][0] < 250:  # déjà transparent
        bbox = img.getbbox()
        return img.crop(bbox) if bbox else img
    rgb = img.convert("RGB")
    filled = rgb.copy()
    w, h = rgb.size
    key = (255, 0, 254)
    for s in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1), (w // 2, 0), (w // 2, h - 1), (0, h // 2), (w - 1, h // 2)]:
        if filled.getpixel(s) != key:
            ImageDraw.floodfill(filled, s, key, thresh=tolerance)
    diff = ImageChops.difference(rgb, filled).convert("L")
    mask = diff.point(lambda v: 0 if v > 0 else 255)
    img.putalpha(ImageChops.multiply(img.getchannel("A"), mask.filter(ImageFilter.GaussianBlur(1))))
    bbox = img.getbbox()
    return img.crop(bbox) if bbox else img


# --------------------------------------------------------------------------- #
# Opérations
# --------------------------------------------------------------------------- #


def generate_sprite(asset: dict[str, Any], store: Store, expression: str = "", pose: str = "", provider: str | None = None) -> dict[str, Any]:
    if asset["type"] not in ("personnage", "objet"):
        raise ValueError("Seuls les personnages et les objets ont des sprites.")
    provider = provider or store.settings()["image_provider"]
    style = store.settings()["style"]
    if asset["type"] == "personnage":
        subject = (f"Full body character, entire figure visible from head to feet, eye-level camera. {asset['description']}. "
                   f"Pose: {pose or 'standing, relaxed, three-quarter view facing right'}. Expression: {expression or 'neutral'}")
    else:
        subject = f"Single prop, eye-level view. {asset['description']}"
    prompt = (f"{subject}. Isolated on a plain flat pure white background, even soft lighting, no cast shadow, "
              f"no ground, no scenery, no text. Style: {style}")
    refs = [store.root / s["path"] for s in asset["sprites"][:2]]
    refs = [r for r in refs if r.exists()]
    if refs:
        prompt += ". Exactly the same design, face, hair and clothing as the reference images."
    if provider == "placeholder":
        img = placeholder_sprite(asset, expression)
    else:
        img = _call(provider, prompt, refs, "1024x1536", transparent=True)
    img = remove_background(img)
    rel = store.new_image(f"{asset['id']}-sprite")
    img.save(store.root / rel, "PNG")
    sprite = {"path": rel, "expression": expression or "neutre", "pose": pose or "debout", "prompt": prompt}
    asset["sprites"].append(sprite)
    store.save_asset(asset)
    return sprite


def generate_backdrop(asset: dict[str, Any], store: Store, extra: str = "", provider: str | None = None) -> str:
    if asset["type"] != "decor":
        raise ValueError("Seuls les décors ont une image de fond.")
    provider = provider or store.settings()["image_provider"]
    prompt = (f"Wide background plate for compositing. {asset['description']}. {extra}. "
              "Eye-level camera at human height, horizon line exactly at mid-height of the image, "
              "clear walkable ground in the lower half, no people, no characters, no text. "
              f"Style: {store.settings()['style']}")
    img = placeholder_backdrop(asset) if provider == "placeholder" else _call(provider, prompt, [], "1536x1024")
    rel = store.new_image(asset["id"])
    img.convert("RGB").save(store.root / rel, "PNG")
    asset["images"].insert(0, rel)
    asset["horizon"] = 0.5
    store.save_asset(asset)
    return rel


def repaint(scene: dict[str, Any], store: Store, render_path: Path, extra: str = "", provider: str | None = None) -> str:
    """Passe finale : l'IA repeint le rendu du moteur en gardant exactement la mise en place."""
    provider = provider or store.settings()["image_provider"]
    who = []
    refs = [render_path]
    for e in scene.get("entities", []):
        a = store.asset(e["asset"])
        if a:
            who.append(f"{a['name']}: {a['description']}")
            if e.get("sprite") and len(refs) < 4:
                refs.append(store.root / e["sprite"])
    prompt = ("Repaint the first image into a finished, coherent illustration. Keep exactly the same composition: "
              "every character and object stays at the same position, size, pose and orientation; keep the camera and horizon. "
              "Integrate lighting, shadows and atmosphere naturally. " + " ".join(who) + f" {extra} Style: {store.settings()['style']}")
    if provider == "placeholder":
        img = Image.open(render_path).convert("RGB").filter(ImageFilter.SMOOTH_MORE)
        ImageDraw.Draw(img).text((16, 16), "passe IA (aperçu sans IA)", fill="white")
    else:
        img = _call(provider, prompt, [r for r in refs if r.exists()], "1536x1024")
    rel = store.new_image(f"{scene['id']}-ia")
    img.convert("RGB").save(store.root / rel, "PNG")
    scene.setdefault("renders", []).insert(0, rel)
    store.save_scene(scene)
    return rel


def realify(render_png: bytes, asset: dict[str, Any], store: Store, anchor: Path | None = None,
            extra: str = "", provider: str | None = None) -> Image.Image:
    """Finition photoréaliste d'un rendu du moteur : même pose, même cadrage, même tenue.

    `anchor` : une vue déjà finie du même personnage, passée en référence pour que toute la série
    garde le même visage, la même peau et les mêmes vêtements.
    """
    provider = provider or store.settings()["image_provider"]
    tmp = store.root / "tmp"
    tmp.mkdir(exist_ok=True)
    src = Image.open(io.BytesIO(render_png)).convert("RGBA")
    flat = Image.new("RGB", src.size, "white")
    flat.paste(src, mask=src.getchannel("A"))
    if provider == "placeholder":
        # aperçu sans IA : léger lissage et contraste, pour tester le circuit
        out = flat.filter(ImageFilter.SMOOTH_MORE)
        out = ImageChops.multiply(out, Image.new("RGB", out.size, (250, 244, 238)))
    else:
        render_path = tmp / f"realify-{asset['id']}.png"
        flat.save(render_path)
        refs = [render_path] + ([anchor] if anchor and anchor.exists() else [])
        prompt = (
            "Photorealistic rendition of the character in the first image: a real person photographed in a studio. "
            "Keep exactly the same pose, body proportions, camera angle and framing, the same clothing, hairstyle and colors. "
            "Realistic skin with natural texture, real fabric with folds, real hair strands, soft studio lighting. "
            "Full body, plain flat pure white background, no shadow on the background, no text. "
            f"Character description: {asset.get('description', '')}. "
            + ("Same person, face, skin tone and outfit as in the second image. " if len(refs) > 1 else "")
            + extra
        )
        size = "1024x1536" if src.height >= src.width else "1536x1024"
        out = _call(provider, prompt, refs, size, transparent=True)
    result = remove_background(out)
    return result


# --------------------------------------------------------------------------- #
# Personnage depuis une image : traits généraux seulement
# --------------------------------------------------------------------------- #

ANALYZE_PROMPT = """Tu regardes l'illustration d'un personnage (dessin, rendu 3D ou personnage original).
Décris seulement des traits généraux, utiles pour régler un personnage 3D générique dans un logiciel :
silhouette, couleurs, coiffure, type de vêtements et accessoires. N'identifie personne, ne nomme aucun
personnage, ne décris pas les traits du visage. Réponds uniquement par un objet JSON :
{"gender": 0..1 (0 = féminin, 1 = masculin), "age": 25..90, "muscle": 0..1, "weight": 0..1,
 "height": mètres (1.45..2.05), "skin": "#rrggbb", "hair": "#rrggbb",
 "hairLength": "rase|court|carre|long|queue|tresse|afro", "eyes": "#rrggbb",
 "top": {"type": "tshirt|chemise|pull|veste|gilet|robe|manteau|armure|autre", "color": "#rrggbb", "color2": "#rrggbb", "pattern": "uni|rayures|carreaux|pois|autre"},
 "bottom": {"type": "pantalon|jean|jupe|short|robe", "color": "#rrggbb"},
 "shoes": {"type": "bottes|chaussures|baskets|sandales", "color": "#rrggbb"},
 "accessories": ["bandeau","gants","echarpe","ceinture","lunettes","chapeau","cape","sac","plastron","epaulieres","brassards","gilet","veste","manteau"]}"""

_ENUMS = {
    "hairLength": {"rase", "court", "carre", "long", "queue", "tresse", "afro"},
    "top.type": {"tshirt", "chemise", "pull", "veste", "gilet", "robe", "manteau", "armure", "autre"},
    "top.pattern": {"uni", "rayures", "carreaux", "pois", "autre"},
    "bottom.type": {"pantalon", "jean", "jupe", "short", "robe"},
    "shoes.type": {"bottes", "chaussures", "baskets", "sandales"},
}
_ACCESSORIES = {"bandeau", "gants", "echarpe", "ceinture", "lunettes", "chapeau", "cape", "sac", "plastron",
                "epaulieres", "brassards", "gilet", "veste", "manteau"}


def sanitize_traits(raw: dict[str, Any]) -> dict[str, Any]:
    """Ne garde que les champs attendus, bornés et au bon format (la réponse d'une IA n'est pas sûre)."""
    def num(v, lo, hi):
        try:
            return min(hi, max(lo, float(v)))
        except (TypeError, ValueError):
            return None

    def hexc(v):
        return v.lower() if isinstance(v, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", v) else None

    out: dict[str, Any] = {}
    for k, lo, hi in (("gender", 0, 1), ("age", 25, 90), ("muscle", 0, 1), ("weight", 0, 1), ("height", 1.45, 2.05)):
        v = num(raw.get(k), lo, hi)
        if v is not None:
            out[k] = round(v, 2)
    for k in ("skin", "hair", "eyes"):
        if hexc(raw.get(k)):
            out[k] = hexc(raw.get(k))
    if raw.get("hairLength") in _ENUMS["hairLength"]:
        out["hairLength"] = raw["hairLength"]
    for part in ("top", "bottom", "shoes"):
        src = raw.get(part) if isinstance(raw.get(part), dict) else {}
        d = {}
        for k in ("type", "pattern"):
            if src.get(k) in _ENUMS.get(f"{part}.{k}", set()):
                d[k] = src[k]
        for k in ("color", "color2"):
            if hexc(src.get(k)):
                d[k] = hexc(src.get(k))
        if d:
            out[part] = d
    acc = raw.get("accessories")
    if isinstance(acc, list):
        out["accessories"] = sorted({a for a in acc if a in _ACCESSORIES})
    return out


def analyze_character(image: bytes, provider: str) -> dict[str, Any]:
    """Traits généraux d'un personnage dessiné (couleurs, coiffure, tenue) via une IA de vision."""
    import json as _json

    if provider == "openai":
        from openai import OpenAI

        url = "data:image/png;base64," + base64.b64encode(image).decode()
        res = OpenAI().chat.completions.create(
            model=os.environ.get("ARGLA_OPENAI_VISION_MODEL", "gpt-4o-mini"),
            messages=[{"role": "user", "content": [{"type": "text", "text": ANALYZE_PROMPT},
                                                   {"type": "image_url", "image_url": {"url": url}}]}],
            response_format={"type": "json_object"},
        )
        text = res.choices[0].message.content or "{}"
    elif provider == "gemini":
        from google import genai

        res = genai.Client().models.generate_content(
            model=os.environ.get("ARGLA_GEMINI_TEXT_MODEL", "gemini-2.5-flash"),
            contents=[ANALYZE_PROMPT, Image.open(io.BytesIO(image))],
            config={"response_mime_type": "application/json"},
        )
        text = res.text or "{}"
    else:
        raise ValueError("Analyse automatique : choisissez OpenAI ou Gemini dans ⚙ (clé dans .env). Sans clé, utilisez la pipette.")
    try:
        raw = _json.loads(text)
    except _json.JSONDecodeError as e:
        raise RuntimeError("réponse illisible de l'IA") from e
    return sanitize_traits(raw if isinstance(raw, dict) else {})
