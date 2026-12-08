"""Génération d'images à partir des notes du coffre.

La cohérence repose sur la bible : le prompt d'un personnage vient toujours de sa
description canonique, et ses images déjà générées sont passées en référence aux
fournisseurs qui l'acceptent (portrait -> scène).

Fournisseurs :
- placeholder : carte locale (Pillow), sans clé, pour tester le pipeline.
- openai      : gpt-image (OPENAI_API_KEY), références via images.edit.
- gemini      : Gemini image (GEMINI_API_KEY / GOOGLE_API_KEY), références en entrée.
"""

from __future__ import annotations

import base64
import hashlib
import io
import os
import textwrap
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

from .schema import Note
from .vault import Vault

KINDS = {
    "personnage": "character reference sheet, full body, front view, neutral pose, plain light background",
    "lieu": "establishing shot, environment concept art, no people",
    "objet": "single object study, centered, plain background, prop concept art",
}


def build_prompt(note: Note, vault: Vault, extra: str = "") -> tuple[str, list[Path]]:
    """Renvoie (prompt, images de référence)."""
    style = vault.settings()["style"]
    refs: list[Path] = []
    d = note.data
    if note.type == "scene":
        parts = [d.get("visual_prompt", "")]
        for c in d.get("characters", []):
            ch = vault.get(c["character_id"])
            if not ch:
                continue
            desc = ch.data.get("visual_prompt") or ch.data.get("appearance", "")
            if c.get("outfit"):
                desc += f", wearing {c['outfit']}"
            parts.append(f"{ch.name}: {desc}; {c.get('action', '')}, {c.get('pose', '')}, {c.get('expression', '')} expression")
            if ch.images:
                refs.append(vault.root / ch.images[0])
        place = vault.get(d.get("place_id", "")) if d.get("place_id") else None
        if place:
            parts.append(f"Setting: {place.data.get('visual_prompt') or place.data.get('description', '')}")
            if place.images:
                refs.append(vault.root / place.images[0])
        for oid in d.get("object_ids", []):
            obj = vault.get(oid)
            if obj:
                parts.append(f"{obj.name}: {obj.data.get('visual_prompt', '')}")
        parts.append(f"{d.get('camera', '')}, {d.get('lighting', '')}, {d.get('time_of_day', '')}, mood: {d.get('mood', '')}")
        if refs:
            parts.append("Keep each character's face, hair and clothing consistent with the reference images.")
    else:
        parts = [KINDS.get(note.type, ""), d.get("visual_prompt") or d.get("appearance") or d.get("description", "")]
        refs = [vault.root / note.images[0]] if note.images else []
    if extra:
        parts.append(extra)
    parts.append(f"Style: {style}")
    prompt = ". ".join(p.strip(" .,;") for p in parts if p and p.strip(" .,;"))
    return prompt, [r for r in refs if r.exists()][:4]


# --------------------------------------------------------------------------- #
# Fournisseurs
# --------------------------------------------------------------------------- #


def _placeholder(prompt: str, note: Note) -> bytes:
    h = hashlib.md5(note.id.encode()).digest()
    w, hgt = 768, 768 if note.type != "scene" else 512
    img = Image.new("RGB", (w, hgt))
    draw = ImageDraw.Draw(img)
    c1, c2 = (h[0] // 2, h[1] // 2, h[2] // 2), (h[3], h[4], h[5])
    for y in range(hgt):
        t = y / hgt
        draw.line([(0, y), (w, y)], fill=tuple(int(a + (b - a) * t) for a, b in zip(c1, c2)))
    try:
        big, small = ImageFont.truetype("arial.ttf", 40), ImageFont.truetype("arial.ttf", 16)
    except OSError:
        big = small = ImageFont.load_default()
    draw.text((30, 30), note.name, fill="white", font=big)
    draw.text((30, 80), f"[{note.type}] aperçu sans IA", fill=(230, 230, 230), font=small)
    y = 120
    for line in textwrap.wrap(prompt, 80)[:28]:
        draw.text((30, y), line, fill=(245, 245, 245), font=small)
        y += 20
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def _placeholder_sprite(note: Note, expression: str, pose: str) -> bytes:
    """Silhouette détourée, pour tester la composition sans IA."""
    h = hashlib.md5(note.id.encode()).digest()
    body, skin = (h[0], h[1], h[2]), (230, 200, 170)
    w, hgt = 400, 800
    img = Image.new("RGBA", (w, hgt), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if note.type == "objet":
        d.rounded_rectangle([110, 520, 290, 700], 30, fill=body + (255,), outline=(255, 255, 255, 255), width=4)
    else:
        d.ellipse([140, 60, 260, 180], fill=skin + (255,))
        d.polygon([(120, 200), (280, 200), (320, 560), (80, 560)], fill=body + (255,))
        d.rectangle([125, 560, 180, 780], fill=tuple(c // 2 for c in body) + (255,))
        d.rectangle([220, 560, 275, 780], fill=tuple(c // 2 for c in body) + (255,))
        mouth = {"triste": (175, 150, 225, 165, 180, 360), "inquiet": (175, 150, 225, 165, 180, 360)}.get(expression, (175, 135, 225, 160, 0, 180))
        d.arc(mouth[:4], mouth[4], mouth[5], fill=(80, 40, 40, 255), width=3)
        d.ellipse([170, 105, 182, 117], fill=(30, 30, 30, 255))
        d.ellipse([218, 105, 230, 117], fill=(30, 30, 30, 255))
    try:
        font = ImageFont.truetype("arial.ttf", 22)
    except OSError:
        font = ImageFont.load_default()
    label = note.name + (f"\n{expression}" if expression else "")
    d.multiline_text((w // 2, 360 if note.type != "objet" else 600), label, fill=(255, 255, 255, 255), font=font, anchor="mm", align="center")
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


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
    contents: list = [prompt] + [Image.open(r) for r in refs]
    res = client.models.generate_content(model=model, contents=contents)
    for part in res.candidates[0].content.parts:
        if getattr(part, "inline_data", None) and part.inline_data.data:
            return part.inline_data.data
    raise RuntimeError("Gemini n'a renvoyé aucune image.")


def _call(provider: str, prompt: str, refs: list[Path], size: str, transparent: bool = False) -> bytes:
    if provider == "openai":
        return _openai(prompt, refs, size, transparent)
    if provider == "gemini":
        return _gemini(prompt, refs)
    raise ValueError(provider)


def remove_background(img: Image.Image, tolerance: int = 38) -> Image.Image:
    """Détoure un sujet posé sur un fond uni : remplissage depuis les bords."""
    img = img.convert("RGBA")
    if img.getextrema()[3][0] < 250:  # déjà de la transparence
        return img
    rgb = img.convert("RGB")
    filled = rgb.copy()
    w, h = rgb.size
    key = (255, 0, 254)
    seeds = [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1), (w // 2, 0), (w // 2, h - 1), (0, h // 2), (w - 1, h // 2)]
    for s in seeds:
        if filled.getpixel(s) != key:
            ImageDraw.floodfill(filled, s, key, thresh=tolerance)
    diff = ImageChops.difference(rgb, filled).convert("L")
    mask = diff.point(lambda v: 0 if v > 0 else 255)  # 0 = fond
    img.putalpha(ImageChops.multiply(img.getchannel("A"), mask.filter(ImageFilter.GaussianBlur(1))))
    bbox = img.getbbox()
    return img.crop(bbox) if bbox else img


def _new_asset(vault: Vault, stem: str) -> str:
    n = 1
    while (vault.root / f"assets/{stem}-{n}.png").exists():
        n += 1
    return f"assets/{stem}-{n}.png"


def generate(note: Note, vault: Vault, extra: str = "", provider: str | None = None) -> str:
    """Génère une illustration pour la note, l'ajoute au coffre, renvoie son chemin relatif."""
    provider = provider or vault.settings()["image_provider"]
    prompt, refs = build_prompt(note, vault, extra)
    if provider == "placeholder":
        data = _placeholder(prompt, note)
    else:
        size = "1536x1024" if note.type in ("scene", "lieu") else "1024x1536" if note.type == "personnage" else "1024x1024"
        data = _call(provider, prompt, refs, size)
    rel = _new_asset(vault, note.id)
    Image.open(io.BytesIO(data)).save(vault.root / rel, "PNG")
    note.images.append(rel)
    note.data.setdefault("prompts", []).append(prompt)
    vault.save(note)
    return rel


def generate_sprite(note: Note, vault: Vault, expression: str = "", pose: str = "", provider: str | None = None) -> dict:
    """Sprite détouré (personnage ou objet) : un asset réutilisable dans les compositions."""
    if note.type not in ("personnage", "objet"):
        raise ValueError("Seuls les personnages et objets ont des sprites.")
    provider = provider or vault.settings()["image_provider"]
    d = note.data
    sprites = d.setdefault("sprites", [])
    if note.type == "personnage":
        desc = d.get("visual_prompt") or d.get("appearance", "")
        subject = f"Full body character sprite, entire figure visible from head to feet. {desc}. Pose: {pose or 'standing, relaxed'}. Expression: {expression or 'neutral'}"
    else:
        subject = f"Single prop sprite. {d.get('visual_prompt') or d.get('description', '')}"
    prompt = (f"{subject}. Isolated on a plain flat pure white background, no ground, no shadow, no scenery, no text. "
              f"Style: {vault.settings()['style']}")
    refs = [vault.root / s["path"] for s in sprites[:1]] + [vault.root / i for i in note.images[:1]]
    refs = [r for r in refs if r.exists()][:3]
    if refs:
        prompt += ". Same character design, face, hair and clothing as the reference images."
    if provider == "placeholder":
        img = Image.open(io.BytesIO(_placeholder_sprite(note, expression, pose)))
    else:
        img = Image.open(io.BytesIO(_call(provider, prompt, refs, "1024x1536", transparent=True)))
    img = remove_background(img)
    rel = _new_asset(vault, f"{note.id}-sprite")
    img.save(vault.root / rel, "PNG")
    sprite = {"path": rel, "expression": expression or "neutre", "pose": pose or "debout"}
    sprites.append(sprite)
    vault.save(note)
    return sprite


def repaint(scene: Note, vault: Vault, composed: Path, extra: str = "", provider: str | None = None) -> str:
    """Rendu IA final : repeint la composition en gardant la mise en place."""
    provider = provider or vault.settings()["image_provider"]
    prompt, refs = build_prompt(scene, vault, extra)
    prompt = ("Repaint the first reference image into a finished, coherent illustration. Keep exactly the same layout: "
              "each character and object stays at the same position, size and orientation. Unify lighting, perspective, "
              "shadows and style. " + prompt)
    if provider == "placeholder":
        img = Image.open(composed).convert("RGB").filter(ImageFilter.GaussianBlur(2))
        ImageDraw.Draw(img).text((20, 20), "rendu IA (aperçu sans IA)", fill="white")
    else:
        img = Image.open(io.BytesIO(_call(provider, prompt, [composed, *refs][:4], "1536x1024")))
    rel = _new_asset(vault, f"{scene.id}-rendu")
    img.save(vault.root / rel, "PNG")
    scene.images.insert(0, rel)
    vault.save(scene)
    return rel
