"""API du moteur + éditeur web."""

from __future__ import annotations

import io
import json
import os
import zipfile
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import imagegen, model3d
from .store import Store

load_dotenv()
WEB = Path(__file__).parent / "web"


class RevalidatedFiles(StaticFiles):
    """Fichiers servis avec « no-cache » : le navigateur revérifie à chaque fois (réponse 304 si
    rien n'a changé). Indispensable ici : modèles, sprites et peinture sont réécrits sous le même nom."""

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


class AssetIn(BaseModel):
    type: str
    name: str
    description: str = ""


class SpriteIn(BaseModel):
    expression: str = ""
    pose: str = ""
    provider: str | None = None


class GenIn(BaseModel):
    extra: str = ""
    provider: str | None = None


class ModelGenIn(BaseModel):
    rig: bool = True
    provider: str | None = None


class SceneIn(BaseModel):
    name: str
    backdrop: str | None = None


class RenpyCharacter(BaseModel):
    key: str
    name: str
    sprite: str
    x: float  # pieds, en fraction de la largeur de l'image
    y: float  # pieds, en fraction de la hauteur
    h: float  # hauteur du sprite, en fraction de la hauteur de l'image
    flip: bool = False


class RenpyLine(BaseModel):
    who: str | None = None
    text: str


class RenpyIn(BaseModel):
    background: str = ""  # PNG du décor rendu (data URL ou base64), sans personnages
    characters: list[RenpyCharacter] = []
    lines: list[RenpyLine] = []


def _rpy_text(text: str) -> str:
    """Texte de réplique Ren'Py : guillemets échappés, crochets et accolades doublés."""
    return text.replace("\\", "\\\\").replace('"', '\\"').replace("[", "[[").replace("{", "{{").replace("\n", "\\n")


def _rpy_tag(name: str, used: set[str]) -> str:
    import re
    import unicodedata

    base = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    base = re.sub(r"[^a-z0-9_]+", "_", base).strip("_") or "perso"
    if base[0].isdigit():
        base = f"p_{base}"
    tag, n = base, 2
    while tag in used or tag in {"bg", "narrator", "e", "config", "renpy", "store", "gui"}:
        tag, n = f"{base}{n}", n + 1
    used.add(tag)
    return tag


def renpy_zip(scene: dict[str, Any], body: RenpyIn, root: Path) -> bytes:
    """Paquet game/ pour Ren'Py : images + script.rpy reproduisant la mise en place de la scène."""
    import base64

    from PIL import Image

    buf = io.BytesIO()
    used: set[str] = set()
    tags: dict[str, str] = {}
    out = [f"# Scène « {scene.get('name', '')} », exportée par Argla.",
           "# Copiez ce dossier game/ dans un projet Ren'Py (créé avec le lanceur Ren'Py).", ""]
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        if body.background:
            data = base64.b64decode(body.background.split(",", 1)[-1])
            if not data.startswith(b"\x89PNG"):
                raise ValueError("Décor : PNG attendu.")
            z.writestr("game/images/argla_bg.png", data)
            out.append('image bg argla = Transform("images/argla_bg.png", xysize=(config.screen_width, config.screen_height))')
        shows = []
        for c in body.characters:
            f = (root / c.sprite).resolve()
            if root.resolve() not in f.parents or not f.exists():
                raise ValueError(f"Sprite introuvable : {c.sprite}")
            tag = tags.get(c.key) or _rpy_tag(c.name, used)
            tags[c.key] = tag
            with Image.open(f) as im:
                ih = im.height
            z.write(f, f"game/images/{tag}.png")
            out.append(f'image {tag} = "images/{tag}.png"')
            out.append(f'define {tag}_c = Character("{_rpy_text(c.name)}")')
            zoom = f"{c.h:.4f} * config.screen_height / {ih}"
            flip = f"-({zoom})" if c.flip else zoom
            shows.append(f"    show {tag} at Transform(xpos={c.x:.4f}, ypos={c.y:.4f}, xanchor=0.5, yanchor=1.0, "
                         f"xzoom={flip}, yzoom={zoom})")
        out += ["", "label start:"]
        out.append("    scene bg argla" if body.background else "    scene black")
        out += shows
        for line in body.lines:
            who = tags.get(line.who or "")
            out.append(f'    {who}_c "{_rpy_text(line.text)}"' if who else f'    "{_rpy_text(line.text)}"')
        out.append("    return")
        z.writestr("game/script.rpy", "\n".join(out) + "\n")
    return buf.getvalue()


def create_app(data_dir: str | Path | None = None) -> FastAPI:
    store = Store(data_dir or os.environ.get("ARGLA_DATA", "data"))
    app = FastAPI(title="Argla")
    app.state.store = store

    def asset_or_404(asset_id: str) -> dict[str, Any]:
        a = store.asset(asset_id)
        if not a:
            raise HTTPException(404, f"Asset inconnu : {asset_id}")
        return a

    def scene_or_404(scene_id: str) -> dict[str, Any]:
        s = store.scene(scene_id)
        if not s:
            raise HTTPException(404, f"Scène inconnue : {scene_id}")
        return s

    def ai(fn, *args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
        except Exception as e:  # erreur du fournisseur : la montrer telle quelle
            raise HTTPException(502, f"Génération impossible : {e}") from e

    # ----------------------------------------------------------------- assets
    @app.get("/api/assets")
    def list_assets(type: str | None = None):
        return store.assets(type)

    @app.post("/api/assets")
    def create_asset(body: AssetIn):
        try:
            return store.create_asset(body.type, body.name, body.description)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e

    @app.get("/api/assets/{asset_id}")
    def get_asset(asset_id: str):
        return asset_or_404(asset_id)

    @app.put("/api/assets/{asset_id}")
    def put_asset(asset_id: str, values: dict[str, Any]):
        a = asset_or_404(asset_id)
        a.update({k: v for k, v in values.items() if k not in ("id", "type")})
        return store.save_asset(a)

    @app.delete("/api/assets/{asset_id}")
    def delete_asset(asset_id: str):
        if not store.delete_asset(asset_id):
            raise HTTPException(404)
        return {"ok": True}

    @app.post("/api/assets/{asset_id}/sprites")
    def new_sprite(asset_id: str, body: SpriteIn):
        a = asset_or_404(asset_id)
        sprite = ai(imagegen.generate_sprite, a, store, body.expression, body.pose, body.provider)
        return {"sprite": sprite, "asset": store.asset(asset_id)}

    @app.post("/api/assets/{asset_id}/sprites/upload")
    async def upload_sprite(asset_id: str, request: Request, expression: str = "neutre", pose: str = "debout",
                            replace: bool = False, keep: bool = False, source: str | None = None,
                            angle: float | None = None, anim: str | None = None, frame: int | None = None,
                            frames: int | None = None, duration: float | None = None, style: str | None = None,
                            crop: bool = True):
        """Sprite fourni tel quel (PNG), par exemple rendu depuis un modèle 3D dans le navigateur."""
        import io as _io

        from PIL import Image

        a = asset_or_404(asset_id)
        if a["type"] == "decor":
            raise HTTPException(400, "Un décor n'a pas de sprite.")
        data = await request.body()
        if not data.startswith(bytes.fromhex("89504e47")):
            raise HTTPException(400, "PNG attendu.")
        img = Image.open(_io.BytesIO(data)).convert("RGBA")
        if keep:  # détouré dans l'éditeur : seulement recadrer sur le sujet
            bbox = img.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox() if crop else None
            img = img.crop(bbox) if bbox else img  # crop=false : cadrage commun déjà fait (planches)
        else:
            img = imagegen.remove_background(img)
        # replace : remplacer le sprite déjà rendu depuis le 3D au lieu d'en ajouter un
        old = next((s for s in a["sprites"] if s.get("source") == "rendu 3D"), None) if replace and not source else None
        rel = old["path"] if old else store.new_image(f"{asset_id}-sprite")
        img.save(store.root / rel, "PNG")
        sprite = {"path": rel, "expression": expression, "pose": pose,
                  "source": source or ("image importée" if keep else "rendu 3D")}
        # vues tirées du modèle 3D : angle et instant d'animation, pour le choix automatique en 2D
        if angle is not None:
            sprite["angle"] = angle % 360
            sprite["style"] = style or "3d"
        if anim:
            sprite.update(anim=anim, frame=frame or 0, frames=frames or 1, duration=duration or 1.0)
        if old:
            a["sprites"][a["sprites"].index(old)] = sprite
        elif source:
            a["sprites"].append(sprite)  # séries de vues : à la suite, sans changer le sprite par défaut
        else:
            a["sprites"].insert(0, sprite)
        return {"sprite": sprite, "asset": store.save_asset(a)}

    @app.post("/api/assets/{asset_id}/realistic")
    async def realistic(asset_id: str, request: Request, anchor: str | None = None, extra: str = "", provider: str | None = None):
        """Finition photoréaliste d'une vue (PNG rendu par le moteur). Renvoie le PNG fini.

        Réponse : l'image, et l'en-tête X-Anchor (à renvoyer pour les vues suivantes de la même
        série, pour garder le même personnage)."""
        import uuid

        a = asset_or_404(asset_id)
        data = await request.body()
        if not data.startswith(bytes.fromhex("89504e47")):
            raise HTTPException(400, "PNG attendu.")
        tmp = store.root / "tmp"
        anchor_path = (tmp / f"anchor-{anchor}.png") if anchor and anchor.replace("-", "").isalnum() else None
        img = ai(imagegen.realify, data, a, store, anchor_path, extra, provider)
        buf = io.BytesIO()
        img.save(buf, "PNG")
        headers = {}
        if not anchor_path:  # première vue de la série : elle devient la référence
            tmp.mkdir(exist_ok=True)
            token = uuid.uuid4().hex[:16]
            img.save(tmp / f"anchor-{token}.png")
            headers["X-Anchor"] = token
        return Response(buf.getvalue(), media_type="image/png", headers=headers)

    @app.post("/api/assets/{asset_id}/backdrop")
    def new_backdrop(asset_id: str, body: GenIn):
        a = asset_or_404(asset_id)
        path = ai(imagegen.generate_backdrop, a, store, body.extra, body.provider)
        return {"image": path, "asset": store.asset(asset_id)}

    @app.post("/api/assets/{asset_id}/model")
    async def upload_model(asset_id: str, request: Request):
        """Modèle 3D (.glb) d'un personnage ou d'un objet, utilisé par le rendu 3D à la place du sprite."""
        a = asset_or_404(asset_id)
        if a["type"] == "decor":
            raise HTTPException(400, "Un décor n'a pas de modèle 3D.")
        data = await request.body()
        if not data.startswith(b"glTF"):
            raise HTTPException(400, "Fichier .glb attendu (glTF binaire).")
        (store.root / "models").mkdir(exist_ok=True)
        rel = f"models/{asset_id}.glb"
        (store.root / rel).write_bytes(data)
        a["model"] = rel
        return store.save_asset(a)

    @app.delete("/api/assets/{asset_id}/model")
    def remove_model(asset_id: str):
        a = asset_or_404(asset_id)
        for k in ("model", "animations", "model_source", "paint", "materials"):
            a.pop(k, None)
        return store.save_asset(a)

    @app.post("/api/assets/{asset_id}/depth")
    async def upload_depth(asset_id: str, request: Request):
        """Carte de profondeur d'un décor (PNG gris, clair = proche), estimée dans le navigateur."""
        a = asset_or_404(asset_id)
        if a["type"] != "decor" or not a["images"]:
            raise HTTPException(400, "Seul un décor avec une image a une profondeur.")
        data = await request.body()
        if not data.startswith(bytes.fromhex("89504e47")):
            raise HTTPException(400, "PNG attendu.")
        rel = f"images/{asset_id}-profondeur.png"
        (store.root / rel).write_bytes(data)
        a["depth"] = {"path": rel, "image": a["images"][0]}  # la carte correspond à cette image-là
        return store.save_asset(a)

    @app.post("/api/assets/{asset_id}/paint")
    async def upload_paint(asset_id: str, request: Request):
        """Couche de peinture du modèle (par sommet), écrite par l'éditeur de matériaux."""
        a = asset_or_404(asset_id)
        if not a.get("model"):
            raise HTTPException(400, "Cet asset n'a pas de modèle 3D.")
        data = await request.body()
        if not data.startswith(b"PLRA"):
            raise HTTPException(400, "Fichier de peinture invalide.")
        (store.root / "models").mkdir(exist_ok=True)
        rel = f"models/{asset_id}-paint.bin"
        (store.root / rel).write_bytes(data)
        a["paint"] = rel
        a["paint_rev"] = int(a.get("paint_rev", 0)) + 1  # pour que les rendus rechargent la peinture
        return store.save_asset(a)

    @app.delete("/api/assets/{asset_id}/paint")
    def delete_paint(asset_id: str):
        a = asset_or_404(asset_id)
        a.pop("paint", None)
        a["paint_rev"] = int(a.get("paint_rev", 0)) + 1
        return store.save_asset(a)

    @app.post("/api/assets/{asset_id}/model/generate")
    def generate_model(asset_id: str, body: ModelGenIn):
        """Lance la génération du modèle 3D (et du squelette) en arrière-plan."""
        a = asset_or_404(asset_id)
        try:
            return model3d.start(a, store, rig=body.rig, provider=body.provider)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e

    @app.get("/api/jobs/{asset_id}")
    def get_job(asset_id: str):
        return model3d.job(asset_id) or {"status": "idle"}

    # ----------------------------------------------------------------- scènes
    @app.get("/api/scenes")
    def list_scenes():
        return store.scenes()

    @app.post("/api/scenes")
    def create_scene(body: SceneIn):
        fields: dict[str, Any] = {}
        if body.backdrop:
            fields["backdrop"] = body.backdrop
        return store.create_scene(body.name, **fields)

    @app.get("/api/scenes/{scene_id}")
    def get_scene(scene_id: str):
        return scene_or_404(scene_id)

    @app.put("/api/scenes/{scene_id}")
    def put_scene(scene_id: str, scene: dict[str, Any]):
        scene_or_404(scene_id)
        scene["id"] = scene_id
        try:
            return store.save_scene(scene)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e

    @app.delete("/api/scenes/{scene_id}")
    def delete_scene(scene_id: str):
        if not store.delete_scene(scene_id):
            raise HTTPException(404)
        return {"ok": True}

    @app.post("/api/scenes/{scene_id}/render")
    async def upload_render(scene_id: str, request: Request):
        """Le rendu est calculé par le moteur dans le navigateur ; on reçoit le PNG."""
        s = scene_or_404(scene_id)
        data = await request.body()
        if not data.startswith(b"\x89PNG"):
            raise HTTPException(400, "PNG attendu.")
        rel = f"images/{scene_id}-rendu.png"
        (store.root / rel).write_bytes(data)
        s["render"] = rel
        store.save_scene(s)
        return {"image": rel}

    @app.post("/api/scenes/{scene_id}/video")
    async def upload_video(scene_id: str, request: Request):
        """Vidéo WebM enregistrée par le moteur 3D dans le navigateur."""
        s = scene_or_404(scene_id)
        data = await request.body()
        if not data.startswith(bytes.fromhex("1a45dfa3")):  # en-tête EBML (WebM)
            raise HTTPException(400, "Vidéo WebM attendue.")
        n = 1
        while (store.root / f"images/{scene_id}-video-{n}.webm").exists():
            n += 1
        rel = f"images/{scene_id}-video-{n}.webm"
        (store.root / rel).write_bytes(data)
        s.setdefault("videos", []).insert(0, rel)
        store.save_scene(s)
        return {"video": rel}

    @app.post("/api/scenes/{scene_id}/repaint")
    def repaint(scene_id: str, body: GenIn):
        s = scene_or_404(scene_id)
        if not s.get("render") or not (store.root / s["render"]).exists():
            raise HTTPException(400, "Faites d'abord un rendu de la scène.")
        return {"image": ai(imagegen.repaint, s, store, store.root / s["render"], body.extra, body.provider)}

    @app.get("/api/scenes/{scene_id}/export")
    def export(scene_id: str):
        """Paquet réutilisable : scene.json, les assets utilisés et leurs images."""
        s = scene_or_404(scene_id)
        assets = {e["asset"]: store.asset(e["asset"]) for e in s["entities"]}
        if s.get("backdrop"):
            assets[s["backdrop"]] = store.asset(s["backdrop"])
        assets = {k: v for k, v in assets.items() if v}
        files = {s.get("render"), *s.get("renders", []), *s.get("videos", [])}
        for a in assets.values():
            files.update(x["path"] for x in a["sprites"])
            files.update(a["images"])
            files.add(a.get("model"))
            files.add(a.get("paint"))
            files.add((a.get("depth") or {}).get("path"))
            files.update((a.get("animations") or {}).values())
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("scene.json", json.dumps({"scene": s, "assets": assets}, ensure_ascii=False, indent=2))
            for f in filter(None, files):
                if (store.root / f).exists():
                    z.write(store.root / f, f)
        return Response(buf.getvalue(), media_type="application/zip",
                        headers={"Content-Disposition": f'attachment; filename="{scene_id}.zip"'})

    @app.post("/api/scenes/{scene_id}/renpy")
    def export_renpy(scene_id: str, body: RenpyIn):
        """Projet Ren'Py (dossier game/) : décor, sprites placés comme dans la scène, répliques."""
        s = scene_or_404(scene_id)
        try:
            return Response(renpy_zip(s, body, store.root), media_type="application/zip",
                            headers={"Content-Disposition": f'attachment; filename="{scene_id}-renpy.zip"'})
        except ValueError as e:
            raise HTTPException(400, str(e)) from e

    # --------------------------------------------------------------- réglages
    @app.post("/api/analyze-character")
    async def analyze_character(request: Request, provider: str | None = None):
        """Traits généraux d'un personnage dessiné (pour préremplir la page de création)."""
        data = await request.body()
        if not (data.startswith(bytes.fromhex("89504e47")) or data.startswith(bytes.fromhex("ffd8")) or data[8:12] == b"WEBP"):
            raise HTTPException(400, "Image PNG, JPEG ou WebP attendue.")
        return ai(imagegen.analyze_character, data, provider or store.settings().get("image_provider", "placeholder"))

    # ----------------------------------------------------------------- bibliothèque
    @app.get("/api/library/{kind}")
    def library_list(kind: str):
        try:
            return store.library(kind)
        except ValueError as e:
            raise HTTPException(404, str(e)) from e

    @app.post("/api/library/{kind}")
    async def library_add(kind: str, request: Request, name: str = "", ext: str = "", meta: str = ""):
        """Ajoute un fichier (corps brut de la requête) ; `ext` : extension (.png, .glb, .target, .json)."""
        data = await request.body()
        if not data:
            raise HTTPException(400, "Fichier vide.")
        if len(data) > 60 * 1024 * 1024:
            raise HTTPException(413, "Fichier trop gros (60 Mo au plus).")
        ext = ext if ext.startswith(".") else f".{ext}"
        checks = {".glb": lambda b: b.startswith(b"glTF"), ".png": lambda b: b.startswith(bytes.fromhex("89504e47")),
                  ".jpg": lambda b: b.startswith(bytes.fromhex("ffd8")), ".webp": lambda b: b[8:12] == b"WEBP"}
        if ext in checks and not checks[ext](data):
            raise HTTPException(400, f"Le fichier n'est pas un {ext} valide.")
        if ext == ".json":
            try:
                json.loads(data.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as e:
                raise HTTPException(400, "JSON invalide.") from e
        if ext == ".target":
            try:
                text = data.decode("utf-8")
            except UnicodeDecodeError as e:
                raise HTTPException(400, "Fichier .target illisible (texte attendu).") from e
            rows = [ln.split() for ln in text.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
            if not rows or any(len(r) != 4 for r in rows):
                raise HTTPException(400, "Fichier .target attendu : une ligne « indice dx dy dz » par sommet.")
            try:
                [(int(r[0]), float(r[1]), float(r[2]), float(r[3])) for r in rows]
            except ValueError as e:
                raise HTTPException(400, "Fichier .target : nombres attendus.") from e
        try:
            extra = json.loads(meta) if meta else {}
        except json.JSONDecodeError as e:
            raise HTTPException(400, "meta : JSON invalide.") from e
        try:
            return store.add_library_item(kind, name, data, ext, extra)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e

    @app.delete("/api/library/{kind}/{ident}")
    def library_delete(kind: str, ident: str):
        try:
            ok = store.delete_library_item(kind, ident)
        except ValueError as e:
            raise HTTPException(404, str(e)) from e
        if not ok:
            raise HTTPException(404)
        return {"ok": True}

    @app.get("/api/settings")
    def get_settings():
        return store.settings()

    @app.put("/api/settings")
    def put_settings(values: dict[str, Any]):
        return store.save_settings(values)

    app.mount("/files", RevalidatedFiles(directory=store.root), name="files")
    # no-cache : après une mise à jour du logiciel, le navigateur reprend les modules modifiés
    app.mount("/static", RevalidatedFiles(directory=WEB), name="static")

    @app.get("/")
    def index():
        return FileResponse(WEB / "index.html", headers={"Cache-Control": "no-cache"})

    @app.get("/creer")
    def create_page():
        return FileResponse(WEB / "creer.html", headers={"Cache-Control": "no-cache"})

    @app.get("/poses")
    def poses_page():
        return FileResponse(WEB / "poses.html", headers={"Cache-Control": "no-cache"})

    @app.get("/aide")
    def help_page():
        return FileResponse(WEB / "aide.html", headers={"Cache-Control": "no-cache"})

    return app
