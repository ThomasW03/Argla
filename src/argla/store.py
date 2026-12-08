"""Stockage du moteur : assets, scènes et images dans un dossier.

    data/
      assets/<id>.json   personnage | objet | decor
      scenes/<id>.json   format de scène du moteur (voir web/engine/scene.js)
      images/*.png       sprites, décors, rendus
      settings.json
"""

from __future__ import annotations

import json
import re
import threading
import unicodedata
from pathlib import Path
from typing import Any

ASSET_TYPES = ("personnage", "objet", "decor")
DEFAULT_HEIGHT = {"personnage": 1.7, "objet": 0.4, "decor": 0.0}
_lock = threading.RLock()


def slugify(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-zA-Z0-9]+", "-", text).strip("-").lower() or "sans-nom"


class Store:
    def __init__(self, root: Path | str):
        self.root = Path(root)
        for d in ("assets", "scenes", "images"):
            (self.root / d).mkdir(parents=True, exist_ok=True)

    # ---------------------------------------------------------------- helpers
    def _read(self, path: Path) -> dict[str, Any] | None:
        return json.loads(path.read_text("utf-8")) if path.exists() else None

    def _write(self, path: Path, data: dict[str, Any]) -> dict[str, Any]:
        with _lock:
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")
            tmp.replace(path)
        return data

    def _unique(self, folder: str, base: str) -> str:
        base, n = slugify(base), 2
        candidate = base
        while (self.root / folder / f"{candidate}.json").exists():
            candidate = f"{base}-{n}"
            n += 1
        return candidate

    def new_image(self, stem: str) -> str:
        """Chemin relatif libre pour une nouvelle image : images/<stem>-<n>.png"""
        n = 1
        while (self.root / f"images/{stem}-{n}.png").exists():
            n += 1
        return f"images/{stem}-{n}.png"

    # ----------------------------------------------------------------- assets
    def assets(self, type: str | None = None) -> list[dict[str, Any]]:
        out = [self._read(p) for p in sorted((self.root / "assets").glob("*.json"))]
        return [a for a in out if a and (not type or a["type"] == type)]

    def asset(self, asset_id: str) -> dict[str, Any] | None:
        return self._read(self.root / "assets" / f"{asset_id}.json")

    def create_asset(self, type: str, name: str, description: str = "", **extra: Any) -> dict[str, Any]:
        if type not in ASSET_TYPES:
            raise ValueError(f"type inconnu : {type}")
        asset = {
            "id": self._unique("assets", name), "type": type, "name": name,
            "description": description, "height": DEFAULT_HEIGHT[type],
            "sprites": [], "images": [], **extra,
        }
        return self.save_asset(asset)

    def save_asset(self, asset: dict[str, Any]) -> dict[str, Any]:
        return self._write(self.root / "assets" / f"{asset['id']}.json", asset)

    def delete_asset(self, asset_id: str) -> bool:
        p = self.root / "assets" / f"{asset_id}.json"
        if p.exists():
            p.unlink()
            return True
        return False

    # ----------------------------------------------------------------- scènes
    def scenes(self) -> list[dict[str, Any]]:
        out = [self._read(p) for p in sorted((self.root / "scenes").glob("*.json"))]
        return [s for s in out if s]

    def scene(self, scene_id: str) -> dict[str, Any] | None:
        return self._read(self.root / "scenes" / f"{scene_id}.json")

    def create_scene(self, name: str, **fields: Any) -> dict[str, Any]:
        # Les valeurs par défaut du moteur sont complétées côté navigateur (scene.js).
        return self.save_scene({"id": self._unique("scenes", name), "name": name, "entities": [], **fields})

    def save_scene(self, scene: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(scene.get("entities"), list):
            raise ValueError("une scène doit avoir une liste d'entités")
        return self._write(self.root / "scenes" / f"{scene['id']}.json", scene)

    def delete_scene(self, scene_id: str) -> bool:
        p = self.root / "scenes" / f"{scene_id}.json"
        if p.exists():
            p.unlink()
            return True
        return False

    # --------------------------------------------------------------- réglages
    # ---------------------------------------------------------------- bibliothèque
    # Éléments importés ou créés par l'utilisateur, communs à tous les personnages :
    # motifs de tissu (images), accessoires et vêtements (.glb), formes MakeHuman (.target),
    # expressions, postures et fiches de personnage (JSON). library/<kind>/index.json + fichiers.
    LIBRARY = {
        "patterns": (".png", ".jpg", ".webp"),
        "accessories": (".glb",),
        "targets": (".target",),
        "expressions": (".json",),
        "postures": (".json",),
        "presets": (".json",),
    }

    def _library_dir(self, kind: str) -> Path:
        if kind not in self.LIBRARY:
            raise ValueError(f"bibliothèque inconnue : {kind}")
        d = self.root / "library" / kind
        d.mkdir(parents=True, exist_ok=True)
        return d

    def library(self, kind: str) -> list[dict[str, Any]]:
        return (self._read(self._library_dir(kind) / "index.json") or {}).get("items", [])

    def add_library_item(self, kind: str, name: str, data: bytes, ext: str, meta: dict[str, Any] | None = None) -> dict[str, Any]:
        """Ajoute un élément (fichier `data`) ; renvoie sa fiche {id, name, file, meta}."""
        d = self._library_dir(kind)
        ext = ext.lower()
        if ext not in self.LIBRARY[kind]:
            raise ValueError(f"format {ext} refusé ici (attendu : {', '.join(self.LIBRARY[kind])})")
        with _lock:
            items = self.library(kind)
            base, n = slugify(name or kind), 2
            ident = base
            while any(i["id"] == ident for i in items):
                ident, n = f"{base}-{n}", n + 1
            (d / f"{ident}{ext}").write_bytes(data)
            item = {"id": ident, "name": (name or ident).strip()[:80], "file": f"library/{kind}/{ident}{ext}", "meta": meta or {}}
            items.append(item)
            self._write(d / "index.json", {"items": items})
        return item

    def delete_library_item(self, kind: str, ident: str) -> bool:
        d = self._library_dir(kind)
        with _lock:
            items = self.library(kind)
            item = next((i for i in items if i["id"] == ident), None)
            if not item:
                return False
            (self.root / item["file"]).unlink(missing_ok=True)
            self._write(d / "index.json", {"items": [i for i in items if i["id"] != ident]})
        return True

    def settings(self) -> dict[str, Any]:
        defaults = {
            "style": "detailed digital painting, soft cinematic lighting, rich colors, concept art",
            "image_provider": "placeholder",
            "model_provider": "placeholder",
        }
        return {**defaults, **(self._read(self.root / "settings.json") or {})}

    def save_settings(self, values: dict[str, Any]) -> dict[str, Any]:
        return self._write(self.root / "settings.json", {**self.settings(), **values})
