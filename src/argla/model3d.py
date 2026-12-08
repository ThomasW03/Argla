"""Génération de modèles 3D à partir des sprites : image -> 3D -> squelette + animations.

Fournisseurs :
- placeholder : « découpe papier » locale (le sprite sur une plaque), sans clé ni réseau.
- meshy       : API Meshy v2 (MESHY_API_KEY). Image to 3D en A-pose, puis Rigging qui
                renvoie le personnage avec squelette et deux animations (marche, course).

Une génération dure de une à plusieurs minutes : elle tourne dans un thread, et l'éditeur
interroge /api/jobs/<asset> pour suivre la progression.
"""

from __future__ import annotations

import base64
import io
import json
import os
import struct
import threading
import time
import traceback
from pathlib import Path
from typing import Any, Callable

import httpx
from PIL import Image

from .store import Store

MESHY_URL = "https://api.meshy.ai/openapi/v2"

# --------------------------------------------------------------------------- #
# Suivi des tâches (en mémoire : une génération en cours est perdue au redémarrage)
# --------------------------------------------------------------------------- #

_jobs: dict[str, dict[str, Any]] = {}
_jobs_lock = threading.Lock()


def job(asset_id: str) -> dict[str, Any] | None:
    with _jobs_lock:
        j = _jobs.get(asset_id)
        return dict(j) if j else None


def _update(asset_id: str, **fields: Any) -> None:
    with _jobs_lock:
        _jobs.setdefault(asset_id, {}).update(fields, updated=time.time())


def start(asset: dict[str, Any], store: Store, rig: bool = True, provider: str | None = None,
          client: httpx.Client | None = None) -> dict[str, Any]:
    """Lance la génération en arrière-plan. Une seule à la fois par asset."""
    current = job(asset["id"])
    if current and current.get("status") == "running":
        raise ValueError("Une génération est déjà en cours pour cet asset.")
    if asset["type"] not in ("personnage", "objet"):
        raise ValueError("Seuls les personnages et les objets ont un modèle 3D.")
    if not asset["sprites"]:
        raise ValueError("Générez d'abord un sprite : il sert d'image de départ.")
    provider = provider or store.settings().get("model_provider", "placeholder")
    rig = rig and asset["type"] == "personnage"
    with _jobs_lock:
        _jobs[asset["id"]] = {"status": "running", "step": "démarrage", "progress": 0, "provider": provider,
                              "rig": rig, "error": None, "started": time.time(), "updated": time.time()}
    t = threading.Thread(target=_run, args=(asset["id"], store, rig, provider, client), daemon=True)
    t.start()
    return job(asset["id"])


def _run(asset_id: str, store: Store, rig: bool, provider: str, client: httpx.Client | None) -> None:
    try:
        asset = store.asset(asset_id)
        sprite = store.root / _best_sprite(asset)["path"]
        progress = lambda step, p: _update(asset_id, step=step, progress=p)  # noqa: E731
        if provider == "meshy":
            result = Meshy(client=client).generate(sprite, asset, rig, progress)
        elif provider == "placeholder":
            progress("découpe papier", 50)
            result = {"model": cutout_glb(sprite), "animations": {}}
        else:
            raise ValueError(f"fournisseur 3D inconnu : {provider}")
        # écrire les fichiers, puis relire l'asset (l'utilisateur a pu le modifier entre-temps)
        (store.root / "models").mkdir(exist_ok=True)
        rel = f"models/{asset_id}.glb"
        (store.root / rel).write_bytes(result["model"])
        anims = {}
        for name, data in result["animations"].items():
            p = f"models/{asset_id}-{name.lower()}.glb"
            (store.root / p).write_bytes(data)
            anims[name] = p
        fresh = store.asset(asset_id) or asset
        fresh["model"] = rel
        fresh["animations"] = anims
        fresh["model_source"] = {"provider": provider, "rigged": bool(anims) or (rig and provider == "meshy"),
                                 "sprite": str(sprite.relative_to(store.root)).replace("\\", "/"), **result.get("meta", {})}
        store.save_asset(fresh)
        _update(asset_id, status="done", step="terminé", progress=100)
    except Exception as e:  # remonter l'erreur telle quelle dans l'éditeur
        traceback.print_exc()
        _update(asset_id, status="error", error=str(e))


def _best_sprite(asset: dict[str, Any]) -> dict[str, Any]:
    """Le sprite le plus neutre (le premier, sauf si un autre est marqué neutre et debout)."""
    for s in asset["sprites"]:
        if s.get("expression") == "neutre" and s.get("pose") == "debout":
            return s
    return asset["sprites"][0]


# --------------------------------------------------------------------------- #
# Meshy
# --------------------------------------------------------------------------- #


class Meshy:
    def __init__(self, api_key: str | None = None, client: httpx.Client | None = None, poll: float = 4.0):
        key = api_key or os.environ.get("MESHY_API_KEY")
        if not key and client is None:
            raise ValueError("MESHY_API_KEY manquante (dans .env).")
        self.http = client or httpx.Client(timeout=60)
        self.headers = {"Authorization": f"Bearer {key}"}
        self.poll = poll

    def _post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        r = self.http.post(f"{MESHY_URL}{path}", json=body, headers=self.headers)
        if r.status_code >= 400:
            raise RuntimeError(f"Meshy {path} : {r.status_code} {r.text[:300]}")
        return r.json()

    def wait(self, task_id: str, label: str, span: tuple[int, int], progress: Callable[[str, int], None]) -> dict[str, Any]:
        lo, hi = span
        while True:
            r = self.http.get(f"{MESHY_URL}/tasks/{task_id}", headers=self.headers)
            if r.status_code >= 400:
                raise RuntimeError(f"Meshy tâche {task_id} : {r.status_code} {r.text[:300]}")
            task = r.json()
            status = task.get("status")
            progress(label, int(lo + (hi - lo) * (task.get("progress") or 0) / 100))
            if status == "SUCCEEDED":
                return task
            if status in ("FAILED", "CANCELED", "EXPIRED"):
                err = task.get("task_error") or {}
                raise RuntimeError(f"Meshy : {label} a échoué ({err.get('code') or status}) {err.get('message') or ''}".strip())
            time.sleep(self.poll)

    def download(self, url: str | None) -> bytes | None:
        if not url:
            return None
        r = self.http.get(url, follow_redirects=True)
        r.raise_for_status()
        return r.content

    def generate(self, sprite: Path, asset: dict[str, Any], rig: bool, progress: Callable[[str, int], None]) -> dict[str, Any]:
        # sprite détouré -> PNG sur fond blanc (meilleure lecture des contours par le modèle)
        img = Image.open(sprite).convert("RGBA")
        flat = Image.new("RGB", img.size, "white")
        flat.paste(img, mask=img.getchannel("A"))
        buf = io.BytesIO()
        flat.save(buf, "PNG")
        data_uri = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()

        body: dict[str, Any] = {
            "image_url": data_uri,
            "ai_model": "latest",
            "should_texture": True,
            "texture_model": "meshy-7",
            "should_remesh": True,           # rester sous la limite de triangles du rigging
            "target_polycount": 30000,
            "target_formats": ["glb"],
            "origin_at": "bottom",
        }
        if rig:
            body["pose_mode"] = "a-pose"     # bras écartés : le squelette se pose mieux
        progress("envoi de l'image", 2)
        task = self._post("/image-to-3d", body)
        task = self.wait(task["id"], "modélisation 3D", (5, 70 if rig else 95), progress)
        model = self.download(task["output"]["model_urls"]["glb"])
        result: dict[str, Any] = {"model": model, "animations": {}, "meta": {"image_task": task["id"]}}

        if rig:
            progress("pose du squelette", 72)
            rig_task = self._post("/rigging", {"input_task_id": task["id"], "height_meters": asset.get("height") or 1.7})
            rig_task = self.wait(rig_task["id"], "pose du squelette", (72, 95), progress)
            out = rig_task["output"]
            result["model"] = self.download(out["rigged_character_glb_url"]) or model
            basic = out.get("basic_animations") or {}
            for name, key in (("Walking", "walking_glb_url"), ("Running", "running_glb_url")):
                data = self.download(basic.get(key))
                if data:
                    result["animations"][name] = data
            result["meta"]["rig_task"] = rig_task["id"]
        progress("téléchargement", 98)
        return result


# --------------------------------------------------------------------------- #
# Découpe papier : un .glb local, le sprite sur une plaque à deux faces
# --------------------------------------------------------------------------- #


def cutout_glb(sprite: Path) -> bytes:
    """Plaque verticale texturée (hauteur 1, pieds à l'origine, face vers +Z), transparence découpée."""
    img = Image.open(sprite).convert("RGBA")
    if max(img.size) > 1024:
        img.thumbnail((1024, 1024))
    png = io.BytesIO()
    img.save(png, "PNG")
    png = png.getvalue()
    a = img.width / img.height
    x = a / 2
    # deux quads (avant / arrière) pour un éclairage correct des deux côtés
    pos = [(-x, 0, 0.005), (x, 0, 0.005), (x, 1, 0.005), (-x, 1, 0.005),
           (x, 0, -0.005), (-x, 0, -0.005), (-x, 1, -0.005), (x, 1, -0.005)]
    nrm = [(0, 0, 1)] * 4 + [(0, 0, -1)] * 4
    uv = [(0, 1), (1, 1), (1, 0), (0, 0), (1, 1), (0, 1), (0, 0), (1, 0)]
    idx = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]

    def pack(fmt: str, rows) -> bytes:
        return b"".join(struct.pack(fmt, *r) for r in rows)

    def pad(b: bytes) -> bytes:
        return b + b"\0" * (-len(b) % 4)

    parts = [pad(pack("<3f", pos)), pad(pack("<3f", nrm)), pad(pack("<2f", uv)), pad(pack("<H", [(i,) for i in idx])), pad(png)]
    views, off = [], 0
    for p in parts:
        views.append({"buffer": 0, "byteOffset": off, "byteLength": len(p)})
        off += len(p)
    views[3]["byteLength"] = len(idx) * 2
    views[4]["byteLength"] = len(png)
    binbuf = b"".join(parts)
    gltf = {
        "asset": {"version": "2.0", "generator": "argla"},
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "name": "cutout"}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2}, "indices": 3, "material": 0}]}],
        "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicFactor": 0, "roughnessFactor": 0.9},
                       "alphaMode": "MASK", "alphaCutoff": 0.35, "doubleSided": False}],
        "textures": [{"source": 0, "sampler": 0}],
        "samplers": [{"magFilter": 9729, "minFilter": 9987}],
        "images": [{"bufferView": 4, "mimeType": "image/png"}],
        "buffers": [{"byteLength": len(binbuf)}],
        "bufferViews": views,
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": 8, "type": "VEC3", "min": [-x, 0, -0.005], "max": [x, 1, 0.005]},
            {"bufferView": 1, "componentType": 5126, "count": 8, "type": "VEC3"},
            {"bufferView": 2, "componentType": 5126, "count": 8, "type": "VEC2"},
            {"bufferView": 3, "componentType": 5123, "count": len(idx), "type": "SCALAR"},
        ],
    }
    js = json.dumps(gltf).encode()
    js += b" " * (-len(js) % 4)
    chunks = struct.pack("<I4s", len(js), b"JSON") + js + struct.pack("<I4s", len(binbuf), b"BIN\0") + binbuf
    return struct.pack("<4sII", b"glTF", 2, 12 + len(chunks)) + chunks
