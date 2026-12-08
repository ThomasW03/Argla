"""Texte -> graphe de scène, avec Claude, puis fusion dans le coffre."""

from __future__ import annotations

import os
from typing import Any

import anthropic

from .schema import Extraction, Note
from .vault import Vault, slugify

MODEL = os.environ.get("ARGLA_MODEL", "claude-opus-5-5")

SYSTEM = """Tu es l'analyste visuel d'un moteur qui transforme des passages de livres en scènes illustrées.
À partir d'un passage, tu extrais un graphe de scène : personnages, lieux, objets et moments (scènes).

Règles :
- Réutilise EXACTEMENT l'id d'une entité de la bible fournie quand le passage parle d'elle (même sous un autre nom). Ne crée une nouvelle entité que si elle est vraiment nouvelle.
- Pour une entité déjà connue, ne renvoie dans appearance/description que ce que le passage ajoute ou contredit ; laisse vide sinon.
- Un passage peut contenir plusieurs moments distincts : une scène par moment visuellement différent (changement de lieu, d'action majeure ou d'instant).
- Quand le texte ne précise pas un élément nécessaire pour dessiner (apparence, lumière, cadrage...), propose une valeur plausible et cohérente avec l'époque et le ton, et liste le champ dans `inferred`.
- Les champs `visual_prompt` sont en anglais, concrets et visuels (formes, couleurs, matières), sans nom propre.
- Les ids sont des slugs : minuscules, tirets, sans accents.
- Pour chaque personnage d'une scène, choisis position, profondeur et direction du regard comme un metteur en scène : une composition lisible, des personnages qui se font face quand ils interagissent, pas deux personnages au même endroit.
- N'inclus que les objets importants pour l'image ou l'histoire."""


def _bible_summary(vault: Vault) -> str:
    lines = []
    for n in vault.all():
        if n.type in ("personnage", "lieu", "objet"):
            aliases = ", ".join(n.data.get("aliases", []))
            desc = n.data.get("appearance") or n.data.get("description") or ""
            lines.append(f"- [{n.type}] id={n.id} | {n.name}" + (f" (alias: {aliases})" if aliases else "") + f" | {desc[:160]}")
    return "\n".join(lines) or "(bible vide)"


def run_extraction(text: str, vault: Vault, client: anthropic.Anthropic | None = None) -> Extraction:
    client = client or anthropic.Anthropic()
    prompt = (
        f"<bible>\n{_bible_summary(vault)}\n</bible>\n\n"
        f"<passage>\n{text}\n</passage>\n\n"
        "Extrais le graphe de scène de ce passage."
    )
    response = client.beta.messages.parse(
        model=MODEL,
        max_tokens=16000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        output_config={"effort": "medium"},
        system=SYSTEM,
        messages=[{"role": "user", "content": prompt}],
        output_format=Extraction,
    )
    if response.stop_reason == "refusal":
        raise RuntimeError("Claude a refusé d'analyser ce passage.")
    if response.parsed_output is None:
        raise RuntimeError(f"Réponse inexploitable (stop_reason={response.stop_reason}).")
    return response.parsed_output


def _merge_list(old: list, new: list) -> list:
    out = list(old)
    for x in new:
        if x and x not in out:
            out.append(x)
    return out


def merge(extraction: Extraction, vault: Vault, text: str, book: str = "", chapter: str = "") -> dict[str, Any]:
    """Écrit l'extraction dans le coffre. Renvoie les ids créés / mis à jour."""
    created: list[str] = []
    updated: list[str] = []
    remap: dict[str, str] = {}  # id proposé par le modèle -> id réel dans le coffre

    def resolve(proposed: str, note_type: str) -> tuple[str, Note | None]:
        pid = slugify(proposed)
        existing = vault.get(pid)
        if existing and existing.type == note_type:
            return pid, existing
        real = vault.unique_id(pid) if existing else pid
        remap[proposed] = real
        return real, None

    def upsert(note_type: str, ent: Any, fields: dict[str, Any]) -> None:
        nid, existing = resolve(ent.id, note_type)
        remap[ent.id] = nid
        if existing:
            for k, v in fields.items():
                cur = existing.data.get(k)
                if isinstance(v, list):
                    existing.data[k] = _merge_list(cur or [], v)
                elif v and not cur:
                    existing.data[k] = v
                elif v and k in ("appearance", "description") and v not in cur:
                    existing.data[k] = f"{cur} {v}"
            vault.save(existing)
            updated.append(nid)
        else:
            vault.save(Note(id=nid, type=note_type, name=ent.name, data={**fields, "inferred": ent.inferred}))
            created.append(nid)

    for c in extraction.characters:
        upsert("personnage", c, {
            "aliases": c.aliases, "appearance": c.appearance, "visual_prompt": c.visual_prompt,
            "traits": c.traits, "relations": [r.model_dump() for r in c.relations],
        })
    for p in extraction.places:
        upsert("lieu", p, {"description": p.description, "visual_prompt": p.visual_prompt})
    for o in extraction.objects:
        upsert("objet", o, {"description": o.description, "visual_prompt": o.visual_prompt})

    # Relations : remapper vers les ids réels.
    for cid in created + updated:
        n = vault.get(cid)
        if n and n.type == "personnage" and n.data.get("relations"):
            for r in n.data["relations"]:
                r["target_id"] = remap.get(r["target_id"], slugify(r["target_id"]))
            vault.save(n)

    # Passage source.
    first_line = text.strip().splitlines()[0][:60] if text.strip() else "passage"
    passage_id = vault.unique_id(f"{book} {chapter} {first_line}" if book else first_line)
    order_base = max((n.data.get("order") or 0 for n in vault.all() if n.type == "scene"), default=0)

    scene_ids = []
    for i, s in enumerate(extraction.scenes, start=1):
        sid = vault.unique_id(s.id)
        vault.save(Note(
            id=sid, type="scene", name=s.title,
            data={
                "summary": s.summary,
                "place_id": remap.get(s.place_id, slugify(s.place_id)) if s.place_id else "",
                "characters": [{**c.model_dump(), "character_id": remap.get(c.character_id, slugify(c.character_id))} for c in s.characters],
                "object_ids": [remap.get(o, slugify(o)) for o in s.object_ids],
                "mood": s.mood, "lighting": s.lighting, "time_of_day": s.time_of_day,
                "camera": s.camera, "visual_prompt": s.visual_prompt, "inferred": s.inferred,
                "book": book, "chapter": chapter, "order": order_base + i, "passage_id": passage_id,
            },
        ))
        scene_ids.append(sid)
        created.append(sid)

    vault.save(Note(id=passage_id, type="passage", name=first_line,
                    data={"text": text, "book": book, "chapter": chapter, "scene_ids": scene_ids}))
    created.append(passage_id)
    return {"created": created, "updated": updated, "scenes": scene_ids, "passage": passage_id}
