"""API HTTP + interface web."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import compose, extract, imagegen
from .schema import Note
from .vault import Vault, slugify

load_dotenv()
WEB = Path(__file__).parent / "web"


class ExtractIn(BaseModel):
    text: str
    book: str = ""
    chapter: str = ""


class GenerateIn(BaseModel):
    extra: str = ""
    provider: str | None = None


class SpriteIn(BaseModel):
    expression: str = ""
    pose: str = ""
    provider: str | None = None


class NoteIn(BaseModel):
    name: str | None = None
    tags: list[str] | None = None
    images: list[str] | None = None
    data: dict[str, Any] | None = None
    notes: str | None = None


class ProjectIn(BaseModel):
    name: str
    description: str = ""


def create_app(vault_dir: str | Path | None = None) -> FastAPI:
    vault = Vault(Path(vault_dir or os.environ.get("ARGLA_VAULT", "vault")))
    app = FastAPI(title="Argla")
    app.state.vault = vault

    def must(note_id: str) -> Note:
        note = vault.get(note_id)
        if not note:
            raise HTTPException(404, f"Note inconnue : {note_id}")
        return note

    @app.get("/api/graph")
    def graph():
        return vault.graph()

    @app.get("/api/notes")
    def notes(type: str | None = None):
        return [n.model_dump() for n in vault.all() if not type or n.type == type]

    @app.get("/api/notes/{note_id}")
    def get_note(note_id: str):
        note = must(note_id)
        prompt, refs = imagegen.build_prompt(note, vault) if note.type in ("personnage", "lieu", "objet", "scene") else ("", [])
        return {**note.model_dump(), "prompt_preview": prompt, "references": [str(r.relative_to(vault.root)).replace("\\", "/") for r in refs]}

    @app.put("/api/notes/{note_id}")
    def update_note(note_id: str, body: NoteIn):
        note = must(note_id)
        for field in ("name", "tags", "images", "notes"):
            if getattr(body, field) is not None:
                setattr(note, field, getattr(body, field))
        if body.data is not None:
            note.data.update(body.data)
            for k in list(note.data):
                if k in body.data and body.data[k] is None:
                    del note.data[k]
        return vault.save(note).model_dump()

    @app.delete("/api/notes/{note_id}")
    def delete_note(note_id: str):
        if not vault.delete(note_id):
            raise HTTPException(404)
        return {"ok": True}

    @app.post("/api/extract")
    def do_extract(body: ExtractIn):
        if not body.text.strip():
            raise HTTPException(400, "Passage vide.")
        try:
            result = extract.run_extraction(body.text, vault)
        except Exception as e:  # remonter l'erreur lisiblement dans l'UI
            raise HTTPException(502, f"Extraction impossible : {e}") from e
        return extract.merge(result, vault, body.text, body.book, body.chapter)

    @app.post("/api/generate/{note_id}")
    def do_generate(note_id: str, body: GenerateIn):
        note = must(note_id)
        try:
            path = imagegen.generate(note, vault, body.extra, body.provider)
        except Exception as e:
            raise HTTPException(502, f"Génération impossible : {e}") from e
        return {"image": path, "note": vault.get(note_id).model_dump()}

    # ------------------------------------------------------- sprites & scènes
    def scene(note_id: str) -> Note:
        n = must(note_id)
        if n.type != "scene":
            raise HTTPException(400, "Ce n'est pas une scène.")
        return n

    @app.post("/api/sprites/{note_id}")
    def new_sprite(note_id: str, body: SpriteIn):
        note = must(note_id)
        try:
            sprite = imagegen.generate_sprite(note, vault, body.expression, body.pose, body.provider)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
        except Exception as e:
            raise HTTPException(502, f"Génération impossible : {e}") from e
        return {"sprite": sprite, "note": vault.get(note_id).model_dump()}

    @app.get("/api/scenes/{note_id}/composition")
    def get_comp(note_id: str):
        return compose.get_composition(scene(note_id), vault)

    @app.post("/api/scenes/{note_id}/composition/auto")
    def auto_comp(note_id: str):
        s = scene(note_id)
        comp = compose.auto_layout(s, vault)
        s.data["composition"] = comp
        vault.save(s)
        return comp

    @app.put("/api/scenes/{note_id}/composition")
    def put_comp(note_id: str, comp: dict[str, Any]):
        s = scene(note_id)
        s.data["composition"] = comp
        vault.save(s)
        return comp

    @app.post("/api/scenes/{note_id}/render")
    def render_comp(note_id: str):
        s = scene(note_id)
        return {"image": compose.save_render(s, vault, compose.get_composition(s, vault))}

    @app.post("/api/scenes/{note_id}/repaint")
    def repaint_comp(note_id: str, body: GenerateIn):
        s = scene(note_id)
        composed = vault.root / compose.save_render(s, vault, compose.get_composition(s, vault))
        try:
            return {"image": imagegen.repaint(vault.get(note_id), vault, composed, body.extra, body.provider)}
        except Exception as e:
            raise HTTPException(502, f"Rendu impossible : {e}") from e

    @app.get("/api/scenes/{note_id}/export")
    def export_scene(note_id: str):
        s = scene(note_id)
        return Response(compose.export_zip(s, vault), media_type="application/zip",
                        headers={"Content-Disposition": f'attachment; filename="{s.id}.zip"'})

    @app.post("/api/projects")
    def new_project(body: ProjectIn):
        pid = vault.unique_id(slugify(body.name))
        return vault.save(Note(id=pid, type="projet", name=body.name, data={"description": body.description, "items": []})).model_dump()

    @app.post("/api/projects/{project_id}/items/{item_id}")
    def add_to_project(project_id: str, item_id: str):
        project, item = must(project_id), must(item_id)
        if item.id not in project.data.setdefault("items", []):
            project.data["items"].append(item.id)
        return vault.save(project).model_dump()

    @app.delete("/api/projects/{project_id}/items/{item_id}")
    def remove_from_project(project_id: str, item_id: str):
        project = must(project_id)
        project.data["items"] = [i for i in project.data.get("items", []) if i != item_id]
        return vault.save(project).model_dump()

    @app.get("/api/settings")
    def get_settings():
        return vault.settings()

    @app.put("/api/settings")
    def put_settings(values: dict[str, Any]):
        return vault.save_settings(values)

    app.mount("/vault", StaticFiles(directory=vault.root), name="vault")
    app.mount("/static", StaticFiles(directory=WEB), name="static")

    @app.get("/")
    def index():
        return FileResponse(WEB / "index.html")

    return app
