"""Modèles de données.

Deux familles :
- `Extraction*` : ce que Claude renvoie quand il lit un passage (sortie structurée).
- `Note` : une entrée du coffre (personnage, lieu, objet, scène, passage, projet),
  stockée en Markdown + frontmatter YAML, lisible par Obsidian.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

NoteType = Literal["personnage", "lieu", "objet", "scene", "passage", "projet"]

# Dossier du coffre pour chaque type de note.
FOLDERS: dict[str, str] = {
    "personnage": "Personnages",
    "lieu": "Lieux",
    "objet": "Objets",
    "scene": "Scenes",
    "passage": "Passages",
    "projet": "Projets",
}


# --------------------------------------------------------------------------- #
# Sortie de l'extraction (texte -> graphe)
# --------------------------------------------------------------------------- #


class Relation(BaseModel):
    target_id: str = Field(description="id d'un autre personnage")
    kind: str = Field(description="nature du lien : frère de, ennemie de, mentor de...")


class ExtractedCharacter(BaseModel):
    id: str = Field(description="id existant de la bible si c'est un personnage connu, sinon un slug nouveau (minuscules, tirets)")
    name: str
    aliases: list[str] = Field(description="autres noms ou surnoms utilisés dans le texte")
    appearance: str = Field(description="description physique canonique en français : âge, corpulence, visage, cheveux, vêtements habituels")
    visual_prompt: str = Field(description="la même apparence en anglais, concise, pour un générateur d'images, sans le nom du personnage")
    traits: list[str] = Field(description="traits de caractère")
    relations: list[Relation]
    inferred: list[str] = Field(description="noms des champs déduits ou inventés faute d'information dans le texte (ex: appearance)")


class ExtractedPlace(BaseModel):
    id: str
    name: str
    description: str = Field(description="description en français")
    visual_prompt: str = Field(description="description visuelle en anglais pour un générateur d'images")
    inferred: list[str]


class ExtractedObject(BaseModel):
    id: str
    name: str
    description: str
    visual_prompt: str
    inferred: list[str]


class SceneCharacter(BaseModel):
    character_id: str
    action: str = Field(description="ce que fait le personnage à ce moment")
    pose: str
    expression: str
    outfit: str = Field(description="tenue dans cette scène si différente de l'habituelle, sinon vide")
    position: Literal["gauche", "centre-gauche", "centre", "centre-droite", "droite"] = Field(
        description="place horizontale dans l'image, en pensant à la composition")
    depth: Literal["premier plan", "milieu", "arrière-plan"]
    facing: Literal["gauche", "face", "droite"] = Field(description="vers où le personnage regarde, souvent vers son interlocuteur")


class ExtractedScene(BaseModel):
    id: str = Field(description="slug unique décrivant le moment")
    title: str
    summary: str = Field(description="résumé du moment en 1-3 phrases, en français")
    place_id: str = Field(description="id du lieu, vide si inconnu")
    characters: list[SceneCharacter]
    object_ids: list[str]
    mood: str
    lighting: str
    time_of_day: str
    camera: str = Field(description="cadrage proposé : plan large, plan rapproché, plongée...")
    visual_prompt: str = Field(description="composition de l'illustration en anglais : qui est où, ce qu'ils font, sans re-décrire l'apparence des personnages")
    inferred: list[str]


class Extraction(BaseModel):
    characters: list[ExtractedCharacter]
    places: list[ExtractedPlace]
    objects: list[ExtractedObject]
    scenes: list[ExtractedScene]


# --------------------------------------------------------------------------- #
# Notes du coffre
# --------------------------------------------------------------------------- #


class Note(BaseModel):
    """Une note du coffre. `data` contient tous les champs propres au type."""

    id: str
    type: NoteType
    name: str
    tags: list[str] = []
    images: list[str] = []  # chemins relatifs au coffre, ex: assets/elena-1.png
    data: dict[str, Any] = {}
    notes: str = ""  # texte libre de l'utilisateur, préservé entre réécritures

    def links(self) -> list[tuple[str, str]]:
        """Liens sortants (cible, nature) pour le graphe."""
        d = self.data
        out: list[tuple[str, str]] = []
        if self.type == "scene":
            if d.get("place_id"):
                out.append((d["place_id"], "se passe à"))
            for c in d.get("characters", []):
                out.append((c["character_id"], c.get("action") or "présent"))
            for o in d.get("object_ids", []):
                out.append((o, "objet"))
            if d.get("passage_id"):
                out.append((d["passage_id"], "extrait de"))
        elif self.type == "personnage":
            for r in d.get("relations", []):
                out.append((r["target_id"], r.get("kind", "")))
        elif self.type == "projet":
            for i in d.get("items", []):
                out.append((i, "contient"))
        return out
