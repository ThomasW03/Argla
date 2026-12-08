"""Le coffre : un dossier de notes Markdown compatible Obsidian.

Chaque note = un fichier `<Dossier>/<id>.md` avec un frontmatter YAML (les données)
et un corps Markdown régénéré (description + [[liens]]), plus une section
`## Notes` libre que l'on ne touche jamais. On peut ouvrir le dossier dans Obsidian
pour avoir la même vue graphe.
"""

from __future__ import annotations

import re
import threading
import unicodedata
from pathlib import Path
from typing import Any

import yaml

from .schema import FOLDERS, Note

NOTES_MARKER = "## Notes"
_lock = threading.RLock()


def slugify(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    text = re.sub(r"[^a-zA-Z0-9]+", "-", text).strip("-").lower()
    return text or "sans-nom"


class Vault:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.assets = self.root / "assets"
        for folder in FOLDERS.values():
            (self.root / folder).mkdir(parents=True, exist_ok=True)
        self.assets.mkdir(parents=True, exist_ok=True)

    # ------------------------------------------------------------------ config
    @property
    def settings_path(self) -> Path:
        return self.root / "argla.yaml"

    def settings(self) -> dict[str, Any]:
        defaults = {
            "style": "detailed digital painting, cinematic lighting, rich colors, concept art",
            "image_provider": "placeholder",
        }
        if self.settings_path.exists():
            defaults.update(yaml.safe_load(self.settings_path.read_text("utf-8")) or {})
        return defaults

    def save_settings(self, values: dict[str, Any]) -> dict[str, Any]:
        merged = {**self.settings(), **values}
        self.settings_path.write_text(yaml.safe_dump(merged, allow_unicode=True), "utf-8")
        return merged

    # ------------------------------------------------------------------- notes
    def _path(self, note_type: str, note_id: str) -> Path:
        return self.root / FOLDERS[note_type] / f"{note_id}.md"

    def all(self) -> list[Note]:
        notes = []
        for folder in FOLDERS.values():
            for p in sorted((self.root / folder).glob("*.md")):
                note = self._read(p)
                if note:
                    notes.append(note)
        return notes

    def get(self, note_id: str) -> Note | None:
        for note_type in FOLDERS:
            p = self._path(note_type, note_id)
            if p.exists():
                return self._read(p)
        return None

    def unique_id(self, base: str) -> str:
        base = slugify(base)
        candidate, n = base, 2
        while self.get(candidate):
            candidate = f"{base}-{n}"
            n += 1
        return candidate

    def save(self, note: Note) -> Note:
        with _lock:
            # Un id ne vit que dans un seul dossier.
            for t in FOLDERS:
                p = self._path(t, note.id)
                if t != note.type and p.exists():
                    p.unlink()
            path = self._path(note.type, note.id)
            front = {
                "id": note.id,
                "type": note.type,
                "name": note.name,
                "tags": note.tags,
                "images": note.images,
                **note.data,
            }
            body = self._render_body(note)
            text = "---\n" + yaml.safe_dump(front, allow_unicode=True, sort_keys=False) + "---\n\n" + body
            text += f"\n{NOTES_MARKER}\n{note.notes.strip()}\n"
            path.write_text(text, "utf-8")
        return note

    def delete(self, note_id: str) -> bool:
        note = self.get(note_id)
        if not note:
            return False
        self._path(note.type, note.id).unlink()
        return True

    def _read(self, path: Path) -> Note | None:
        text = path.read_text("utf-8")
        if not text.startswith("---"):
            return None
        try:
            _, front, body = text.split("---", 2)
            meta = yaml.safe_load(front) or {}
        except ValueError:
            return None
        notes = body.split(NOTES_MARKER, 1)[1].strip() if NOTES_MARKER in body else ""
        core = {k: meta.pop(k, None) for k in ("id", "type", "name", "tags", "images")}
        return Note(
            id=core["id"] or path.stem,
            type=core["type"],
            name=core["name"] or path.stem,
            tags=core["tags"] or [],
            images=core["images"] or [],
            data=meta,
            notes=notes,
        )

    # -------------------------------------------------------------- rendering
    def _link(self, note_id: str) -> str:
        target = self.get(note_id)
        return f"[[{note_id}|{target.name}]]" if target else f"[[{note_id}]]"

    def _render_body(self, n: Note) -> str:
        d = n.data
        lines = [f"# {n.name}", ""]
        for img in n.images[:1]:
            lines += [f"![[{Path(img).name}]]", ""]
        if n.type == "personnage":
            if d.get("aliases"):
                lines.append(f"*Aussi appelé : {', '.join(d['aliases'])}*\n")
            lines += [d.get("appearance", ""), ""]
            if d.get("traits"):
                lines.append("**Traits :** " + ", ".join(d["traits"]) + "\n")
            if d.get("relations"):
                lines.append("## Relations")
                lines += [f"- {r.get('kind', '')} {self._link(r['target_id'])}" for r in d["relations"]]
                lines.append("")
        elif n.type in ("lieu", "objet"):
            lines += [d.get("description", ""), ""]
        elif n.type == "scene":
            where = f" — {d.get('book', '')} ch. {d.get('chapter', '')}" if d.get("book") else ""
            lines += [f"*Moment n°{d.get('order', '?')}{where}*", "", d.get("summary", ""), ""]
            if d.get("place_id"):
                lines.append(f"**Lieu :** {self._link(d['place_id'])}")
            if d.get("characters"):
                lines.append("**Personnages :**")
                lines += [f"- {self._link(c['character_id'])} — {c.get('action', '')}" for c in d["characters"]]
            if d.get("object_ids"):
                lines.append("**Objets :** " + ", ".join(self._link(o) for o in d["object_ids"]))
            lines.append(f"\n**Ambiance :** {d.get('mood', '')} · {d.get('lighting', '')} · {d.get('time_of_day', '')}")
            if d.get("passage_id"):
                lines.append(f"\nSource : {self._link(d['passage_id'])}")
            lines.append("")
        elif n.type == "passage":
            lines += ["> " + d.get("text", "").replace("\n", "\n> "), ""]
            if d.get("scene_ids"):
                lines.append("Scènes : " + ", ".join(self._link(s) for s in d["scene_ids"]))
        elif n.type == "projet":
            lines += [d.get("description", ""), ""]
            lines += [f"- {self._link(i)}" for i in d.get("items", [])]
        if n.images[1:]:
            lines += ["", "## Galerie"] + [f"![[{Path(i).name}]]" for i in n.images[1:]]
        return "\n".join(lines).rstrip() + "\n"

    # ------------------------------------------------------------------ graph
    def graph(self) -> dict[str, Any]:
        notes = self.all()
        ids = {n.id for n in notes}
        nodes = [
            {
                "id": n.id,
                "name": n.name,
                "type": n.type,
                "tags": n.tags,
                "image": n.images[0] if n.images else None,
                "order": n.data.get("order"),
                "chapter": n.data.get("chapter"),
                "book": n.data.get("book"),
            }
            for n in notes
        ]
        links = [
            {"source": n.id, "target": t, "label": label}
            for n in notes
            for t, label in n.links()
            if t in ids and t != n.id
        ]
        return {"nodes": nodes, "links": links}
