"""Tests du pipeline sans appel réseau : une extraction factice est fusionnée dans un coffre temporaire."""

from pathlib import Path

from fastapi.testclient import TestClient

from argla import extract, imagegen
from argla.schema import Extraction
from argla.server import create_app
from argla.vault import Vault

from argla.demo import FAKE


def test_merge_and_generate(tmp_path: Path):
    vault = Vault(tmp_path)
    result = extract.merge(Extraction.model_validate(FAKE), vault, "Elena tendit la boussole...", "Le Livre", "1")
    assert "elena" in result["created"] and len(result["scenes"]) == 1

    # Le coffre est du Markdown lisible par Obsidian.
    md = (tmp_path / "Personnages" / "elena.md").read_text("utf-8")
    assert md.startswith("---") and "[[marek|Marek]]" in md

    # Une seconde extraction met à jour au lieu de dupliquer.
    again = extract.merge(Extraction.model_validate(FAKE), vault, "Plus tard...", "Le Livre", "2")
    assert "elena" in again["updated"] and again["scenes"][0] != result["scenes"][0]

    # Portrait puis scène : le portrait sert de référence.
    imagegen.generate(vault.get("elena"), vault)
    prompt, refs = imagegen.build_prompt(vault.get(result["scenes"][0]), vault)
    assert "braided black hair" in prompt and refs

    g = vault.graph()
    assert {"source": result["scenes"][0], "target": "elena", "label": "tend la boussole"} in g["links"]


def test_api(tmp_path: Path):
    vault = Vault(tmp_path)
    extract.merge(Extraction.model_validate(FAKE), vault, "texte", "", "")
    client = TestClient(create_app(tmp_path))
    assert client.get("/").status_code == 200
    assert len(client.get("/api/graph").json()["nodes"]) == 6
    r = client.post("/api/generate/port-de-vell", json={})
    assert r.status_code == 200 and client.get(f"/vault/{r.json()['image']}").status_code == 200
    p = client.post("/api/projects", json={"name": "Mon jeu"}).json()
    client.post(f"/api/projects/{p['id']}/items/elena")
    assert client.get(f"/api/notes/{p['id']}").json()["data"]["items"] == ["elena"]
    client.put("/api/notes/elena", json={"tags": ["héros"], "data": {"appearance": "Corrigée"}})
    assert client.get("/api/notes/elena").json()["data"]["appearance"] == "Corrigée"


def test_compositor(tmp_path: Path):
    from PIL import Image

    from argla import compose

    vault = Vault(tmp_path)
    sid = extract.merge(Extraction.model_validate(FAKE), vault, "texte", "", "")["scenes"][0]
    imagegen.generate(vault.get("port-de-vell"), vault)
    for cid in ("elena", "marek"):
        imagegen.generate_sprite(vault.get(cid), vault, expression="grave")
    sprite = Image.open(tmp_path / vault.get("elena").data["sprites"][0]["path"])
    assert sprite.mode == "RGBA" and sprite.getextrema()[3][0] == 0  # fond transparent

    comp = compose.auto_layout(vault.get(sid), vault)
    elena, marek = (next(l for l in comp["layers"] if l["ref"] == r) for r in ("elena", "marek"))
    assert elena["x"] < marek["x"] and marek["flip"] and comp["background"]

    client = TestClient(create_app(tmp_path))
    comp["layers"][0]["x"] = 0.1
    client.put(f"/api/scenes/{sid}/composition", json=comp)
    assert client.get(f"/api/scenes/{sid}/composition").json()["layers"][0]["x"] == 0.1
    img = client.post(f"/api/scenes/{sid}/render").json()["image"]
    assert Image.open(tmp_path / img).size == (1536, 1024)
    assert client.post(f"/api/scenes/{sid}/repaint", json={}).status_code == 200
    z = client.get(f"/api/scenes/{sid}/export")
    assert z.headers["content-type"] == "application/zip" and len(z.content) > 1000


def test_remove_background():
    from PIL import Image, ImageDraw

    img = Image.new("RGB", (100, 100), "white")
    ImageDraw.Draw(img).ellipse([30, 30, 70, 70], fill="red")
    out = imagegen.remove_background(img)
    assert out.size[0] < 50 and out.getpixel((0, 0))[3] == 0
