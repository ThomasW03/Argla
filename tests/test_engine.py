"""Tests du moteur côté serveur (sans réseau : fournisseur d'images local)."""

import io
import json
import subprocess
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from argla import imagegen
from argla.cli import seed_demo
from argla.server import create_app
from argla.store import Store

WEB = Path(__file__).parents[1] / "src" / "argla" / "web"


def test_demo_and_api(tmp_path: Path):
    scene_id = seed_demo(tmp_path)
    client = TestClient(create_app(tmp_path))
    assert client.get("/").status_code == 200

    scene = client.get(f"/api/scenes/{scene_id}").json()
    assert len(scene["entities"]) == 3 and scene["backdrop"] == "port-de-vell"

    # les images des assets sont servies
    elena = client.get("/api/assets/elena").json()
    sprite = client.get(f"/files/{elena['sprites'][0]['path']}")
    img = Image.open(io.BytesIO(sprite.content))
    assert img.mode == "RGBA" and img.getextrema()[3][0] == 0  # fond transparent

    # nouvelle variante de sprite, nouvel asset, décor
    r = client.post("/api/assets/elena/sprites", json={"expression": "souriante"})
    assert r.status_code == 200 and len(r.json()["asset"]["sprites"]) == 2
    a = client.post("/api/assets", json={"type": "decor", "name": "Forêt", "description": "pine forest"}).json()
    assert client.post(f"/api/assets/{a['id']}/backdrop", json={}).json()["asset"]["horizon"] == 0.5
    assert client.post("/api/assets/foret/sprites", json={}).status_code == 400  # un décor n'a pas de sprite

    # enregistrement de la scène telle que l'éditeur l'envoie
    scene["entities"][0]["x"] = -2.0
    scene["light"] = {"preset": "nuit"}
    assert client.put(f"/api/scenes/{scene_id}", json=scene).status_code == 200
    assert client.get(f"/api/scenes/{scene_id}").json()["entities"][0]["x"] == -2.0

    # rendu envoyé par le navigateur, passe IA, export
    assert client.post(f"/api/scenes/{scene_id}/repaint", json={}).status_code == 400  # pas encore de rendu
    png = io.BytesIO()
    Image.new("RGB", (1536, 1024), "navy").save(png, "PNG")
    r = client.post(f"/api/scenes/{scene_id}/render", content=png.getvalue(), headers={"Content-Type": "image/png"})
    assert r.status_code == 200
    assert client.post(f"/api/scenes/{scene_id}/repaint", json={}).status_code == 200
    z = zipfile.ZipFile(io.BytesIO(client.get(f"/api/scenes/{scene_id}/export").content))
    manifest = json.loads(z.read("scene.json"))
    assert set(manifest["assets"]) == {"elena", "marek", "boussole", "port-de-vell"}
    assert manifest["scene"]["render"] in z.namelist()


def test_store_unique_ids(tmp_path: Path):
    store = Store(tmp_path)
    a = store.create_asset("personnage", "Élise")
    b = store.create_asset("personnage", "Élise")
    assert (a["id"], b["id"]) == ("elise", "elise-2") and a["height"] == 1.7


def test_remove_background():
    img = Image.new("RGB", (100, 100), "white")
    ImageDraw.Draw(img).ellipse([30, 30, 70, 70], fill="red")
    out = imagegen.remove_background(img)
    assert out.size[0] < 50 and out.getpixel((0, 0))[3] == 0


def test_camera_math_js():
    """La projection et son inverse (scene.js) doivent être cohérentes : un point déplacé au sol reste au sol."""
    script = """
    import { camera, normalize, shadowVector } from './engine/scene.js';
    const s = normalize({ entities: [] });
    const cam = camera(s);
    for (const [x, z] of [[0, 5], [-3, 12], [2.5, 1.5]]) {
      const p = cam.project(x, 0, z);
      const g = cam.unproject(p.x, p.y);
      if (Math.abs(g.x - x) > 1e-9 || Math.abs(g.z - z) > 1e-9) throw new Error('aller-retour faux');
    }
    // plus loin = plus petit et plus près de l'horizon
    if (!(cam.size(1.7, 10) < cam.size(1.7, 5))) throw new Error('taille');
    if (!(cam.project(0, 0, 10).y < cam.project(0, 0, 5).y)) throw new Error('profondeur');
    if (cam.unproject(100, cam.horizon - 10) !== null) throw new Error('ciel');
    // soleil de face : l'ombre part vers le fond
    if (!(shadowVector({ azimuth: 0, elevation: 30 }).dz > 0)) throw new Error('ombre');
    console.log('ok');
    """
    out = subprocess.run(["node", "--input-type=module", "-e", script], cwd=WEB, capture_output=True, text=True)
    assert out.stdout.strip() == "ok", out.stderr


def make_box_glb(w=0.5, h=1.8, d=0.3) -> bytes:
    """Petit modèle .glb (une boîte), pour tester l'import sans dépendance."""
    import struct

    x, z = w / 2, d / 2
    v = [(-x, 0, -z), (x, 0, -z), (x, h, -z), (-x, h, -z), (-x, 0, z), (x, 0, z), (x, h, z), (-x, h, z)]
    idx = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5, 3, 7, 6, 3, 6, 2, 0, 1, 5, 0, 5, 4]
    pos = b"".join(struct.pack("<3f", *p) for p in v)
    ind = b"".join(struct.pack("<H", i) for i in idx)
    ind += b"\0" * (-len(ind) % 4)
    binbuf = pos + ind
    gltf = {
        "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1, "material": 0}]}],
        "materials": [{"pbrMetallicRoughness": {"baseColorFactor": [0.8, 0.3, 0.2, 1], "roughnessFactor": 0.8, "metallicFactor": 0}}],
        "buffers": [{"byteLength": len(binbuf)}],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(pos)}, {"buffer": 0, "byteOffset": len(pos), "byteLength": len(idx) * 2}],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": 8, "type": "VEC3", "min": [-x, 0, -z], "max": [x, h, z]},
            {"bufferView": 1, "componentType": 5123, "count": len(idx), "type": "SCALAR"},
        ],
    }
    js = json.dumps(gltf).encode()
    js += b" " * (-len(js) % 4)
    chunks = struct.pack("<I4s", len(js), b"JSON") + js + struct.pack("<I4s", len(binbuf), b"BIN\0") + binbuf
    return struct.pack("<4sII", b"glTF", 2, 12 + len(chunks)) + chunks


def test_model_upload(tmp_path: Path):
    seed_demo(tmp_path)
    client = TestClient(create_app(tmp_path))
    assert client.post("/api/assets/elena/model", content=b"pas un modele").status_code == 400
    assert client.post("/api/assets/port-de-vell/model", content=make_box_glb()).status_code == 400
    a = client.post("/api/assets/elena/model", content=make_box_glb()).json()
    assert a["model"] == "models/elena.glb" and client.get("/files/models/elena.glb").content[:4] == b"glTF"
    z = zipfile.ZipFile(io.BytesIO(client.get("/api/scenes/depart-a-l-aube/export").content))
    assert "models/elena.glb" in z.namelist()
    assert "model" not in client.delete("/api/assets/elena/model").json()


def _wait_job(client, asset_id, timeout=10):
    import time
    end = time.time() + timeout
    while time.time() < end:
        j = client.get(f"/api/jobs/{asset_id}").json()
        if j["status"] in ("done", "error"):
            return j
        time.sleep(0.05)
    raise AssertionError("la génération ne s'est pas terminée")


def test_generate_model_placeholder(tmp_path: Path):
    seed_demo(tmp_path)
    client = TestClient(create_app(tmp_path))
    assert client.post("/api/assets/port-de-vell/model/generate", json={}).status_code == 400
    assert client.post("/api/assets/elena/model/generate", json={"provider": "placeholder"}).status_code == 200
    j = _wait_job(client, "elena")
    assert j["status"] == "done", j
    a = client.get("/api/assets/elena").json()
    glb = client.get(f"/files/{a['model']}").content
    assert glb[:4] == b"glTF"
    gltf = json.loads(glb[20:20 + int.from_bytes(glb[12:16], "little")])
    assert gltf["materials"][0]["alphaMode"] == "MASK" and gltf["images"][0]["mimeType"] == "image/png"


def test_generate_model_meshy_flow(tmp_path: Path):
    """Le déroulé Meshy (image -> 3D -> squelette -> téléchargements), avec un faux serveur."""
    import httpx

    from argla import model3d

    seed_demo(tmp_path)
    store = Store(tmp_path)
    calls = []
    polls = {"t1": 0, "r1": 0}

    def handler(req: httpx.Request) -> httpx.Response:
        calls.append((req.method, req.url.path))
        if req.url.path.endswith("/image-to-3d"):
            body = json.loads(req.content)
            assert body["image_url"].startswith("data:image/png;base64,")
            calls.append(("pose", body.get("pose_mode")))
            assert body["should_remesh"] is True and req.headers["authorization"] == "Bearer test"
            return httpx.Response(202, json={"id": "t1", "status": "PENDING"})
        if req.url.path.endswith("/rigging"):
            body = json.loads(req.content)
            assert body == {"input_task_id": "t1", "height_meters": 1.7}
            return httpx.Response(202, json={"id": "r1", "status": "PENDING"})
        if req.url.path.endswith("/tasks/t1"):
            polls["t1"] += 1
            done = polls["t1"] > 1
            return httpx.Response(200, json={"id": "t1", "status": "SUCCEEDED" if done else "IN_PROGRESS", "progress": 100 if done else 40,
                                             "output": {"model_urls": {"glb": "https://assets.example/model.glb"}} if done else None})
        if req.url.path.endswith("/tasks/r1"):
            return httpx.Response(200, json={"id": "r1", "status": "SUCCEEDED", "progress": 100, "output": {
                "rigged_character_glb_url": "https://assets.example/rigged.glb",
                "basic_animations": {"walking_glb_url": "https://assets.example/walk.glb", "running_glb_url": None}}})
        if req.url.host == "assets.example":
            return httpx.Response(200, content=b"glTF-" + req.url.path.encode())
        return httpx.Response(404)

    fake = httpx.Client(transport=httpx.MockTransport(handler))
    meshy = model3d.Meshy(api_key="test", client=fake, poll=0)
    elena = store.asset("elena")
    result = meshy.generate(store.root / elena["sprites"][0]["path"], elena, rig=True, progress=lambda s, p: None)
    assert result["model"] == b"glTF-/rigged.glb"
    assert result["animations"] == {"Walking": b"glTF-/walk.glb"}  # la course absente est ignorée
    assert ("POST", "/openapi/v2/rigging") in calls and ("pose", "a-pose") in calls

    # un objet n'est pas riggé et n'a pas de pose imposée
    def obj_handler(req):
        if req.url.path.endswith("/image-to-3d"):
            assert "pose_mode" not in json.loads(req.content)
        return handler(req)
    polls["t1"] = 5
    meshy = model3d.Meshy(api_key="test", client=httpx.Client(transport=httpx.MockTransport(obj_handler)), poll=0)
    boussole = store.asset("boussole")
    r = meshy.generate(store.root / boussole["sprites"][0]["path"], boussole, rig=False, progress=lambda s, p: None)
    assert r["model"] == b"glTF-/model.glb" and r["animations"] == {}


def test_video_upload(tmp_path: Path):
    scene_id = seed_demo(tmp_path)
    client = TestClient(create_app(tmp_path))
    assert client.post(f"/api/scenes/{scene_id}/video", content=b"pas une video").status_code == 400
    webm = b"\x1a\x45\xdf\xa3" + b"\0" * 64
    r = client.post(f"/api/scenes/{scene_id}/video", content=webm).json()
    assert r["video"] == f"images/{scene_id}-video-1.webm"
    assert client.post(f"/api/scenes/{scene_id}/video", content=webm).json()["video"].endswith("-2.webm")
    z = zipfile.ZipFile(io.BytesIO(client.get(f"/api/scenes/{scene_id}/export").content))
    assert r["video"] in z.namelist()


def test_sprite_upload(tmp_path: Path):
    seed_demo(tmp_path)
    client = TestClient(create_app(tmp_path))
    a = client.post("/api/assets", json={"type": "personnage", "name": "Dragon", "description": "procédural"}).json()
    assert client.post(f"/api/assets/{a['id']}/sprites/upload", content=b"nope").status_code == 400
    img = Image.new("RGBA", (200, 300), (0, 0, 0, 0))
    ImageDraw.Draw(img).rectangle([50, 40, 150, 280], fill=(90, 60, 160, 255))
    buf = io.BytesIO()
    img.save(buf, "PNG")
    r = client.post(f"/api/assets/{a['id']}/sprites/upload?pose=dressé", content=buf.getvalue()).json()
    assert r["sprite"]["pose"] == "dressé" and r["asset"]["sprites"][0]["source"] == "rendu 3D"
    out = Image.open(io.BytesIO(client.get(f"/files/{r['sprite']['path']}").content))
    assert out.size == (101, 241)  # recadré sur le sujet
    r2 = client.post(f"/api/assets/{a['id']}/sprites/upload?replace=true", content=buf.getvalue()).json()
    assert len(r2["asset"]["sprites"]) == 1 and r2["sprite"]["path"] == r["sprite"]["path"]


def test_paint_upload(tmp_path: Path):
    seed_demo(tmp_path)
    client = TestClient(create_app(tmp_path))
    assert client.post("/api/assets/elena/paint", content=b"PLRA").status_code == 400  # pas de modèle
    client.post("/api/assets/elena/model", content=make_box_glb())
    assert client.post("/api/assets/elena/paint", content=b"nope").status_code == 400
    a = client.post("/api/assets/elena/paint", content=b"PLRA" + b"\0" * 32).json()
    assert a["paint"] == "models/elena-paint.bin" and a["paint_rev"] == 1
    assert client.post("/api/assets/elena/paint", content=b"PLRA" + b"\1" * 32).json()["paint_rev"] == 2
    z = zipfile.ZipFile(io.BytesIO(client.get("/api/scenes/depart-a-l-aube/export").content))
    assert "models/elena-paint.bin" in z.namelist()
    assert "paint" not in client.delete("/api/assets/elena/paint").json()


def test_depth_upload(tmp_path: Path):
    seed_demo(tmp_path)
    client = TestClient(create_app(tmp_path))
    png = io.BytesIO()
    Image.new("L", (64, 40), 128).save(png, "PNG")
    assert client.post("/api/assets/elena/depth", content=png.getvalue()).status_code == 400
    a = client.post("/api/assets/port-de-vell/depth", content=png.getvalue()).json()
    assert a["depth"]["path"] == "images/port-de-vell-profondeur.png" and a["depth"]["image"] == a["images"][0]


def test_depth_calibration_js():
    """Sur une disparité parfaite (proportionnelle à 1/z du sol), la calibration retrouve le sol exact."""
    script = """
    import { calibrate, depthAt, groundDepth } from './engine/depth.js';
    const cam = { fov: 45, height: 1.6, horizon: 0.5 };
    const w = 120, h = 80, disp = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const zg = groundDepth((y + 0.5) / h, cam);
      disp[y * w + x] = zg < Infinity ? 40 / zg * 25 : 0;   // disparité = k / z
    }
    const cal = calibrate(disp, w, h, cam);
    const v = 0.8, z = depthAt(disp[Math.floor(v * h) * w + 5], (Math.floor(v * h) + 0.5) / h, cal, cam);
    const zg = groundDepth((Math.floor(v * h) + 0.5) / h, cam);
    if (Math.abs(z - zg) / zg > 0.02) throw new Error('sol ' + z + ' vs ' + zg);
    // un objet plus proche que le sol derrière lui est conservé
    const near = depthAt(1000, 0.55, cal, cam);
    if (!(near < groundDepth(0.55, cam))) throw new Error('objet');
    // le ciel part au loin
    if (depthAt(0, 0.2, cal, cam) < 500) throw new Error('ciel');
    console.log('ok');
    """
    out = subprocess.run(["node", "--input-type=module", "-e", script], cwd=WEB, capture_output=True, text=True)
    assert out.stdout.strip() == "ok", out.stderr


def test_sprite_upload_keep(tmp_path: Path):
    """Un sprite détouré dans l'éditeur (keep) est seulement recadré : le fond blanc gardé n'est pas retiré."""
    seed_demo(tmp_path)
    client = TestClient(create_app(tmp_path))
    img = Image.new("RGBA", (200, 300), (0, 0, 0, 0))
    ImageDraw.Draw(img).rectangle([40, 30, 160, 290], fill=(255, 255, 255, 255))  # sujet blanc
    buf = io.BytesIO()
    img.save(buf, "PNG")
    r = client.post("/api/assets/elena/sprites/upload?keep=true&expression=souriante", content=buf.getvalue()).json()
    assert r["sprite"]["source"] == "image importée" and r["sprite"]["expression"] == "souriante"
    out = Image.open(io.BytesIO(client.get(f"/files/{r['sprite']['path']}").content))
    assert out.size == (121, 261) and out.getpixel((60, 130))[3] == 255


def test_sprite_views_metadata(tmp_path: Path):
    seed_demo(tmp_path)
    client = TestClient(create_app(tmp_path))
    img = Image.new("RGBA", (100, 200), (0, 0, 0, 0))
    ImageDraw.Draw(img).rectangle([20, 10, 80, 190], fill=(200, 100, 50, 255))
    buf = io.BytesIO()
    img.save(buf, "PNG")
    first = client.get("/api/assets/elena").json()["sprites"][0]["path"]
    q = "keep=true&source=vues%203D&angle=450&anim=Walking&frame=2&frames=6&pose=marche"
    r = client.post(f"/api/assets/elena/sprites/upload?{q}", content=buf.getvalue()).json()
    s = r["sprite"]
    assert s["angle"] == 90 and s["anim"] == "Walking" and (s["frame"], s["frames"]) == (2, 6) and s["source"] == "vues 3D"
    assert r["asset"]["sprites"][0]["path"] == first and r["asset"]["sprites"][-1]["path"] == s["path"]  # ajouté à la fin


def test_sprite_for_js():
    """Choix automatique du sprite en 2D : angle le plus proche, puis image d'animation la plus proche."""
    script = """
    import { spriteFor } from './engine/render2d.js';
    const views = [0, 90, 180, 270].map((a) => ({ path: 'v' + a, angle: a }));
    const walk = [0, 90].flatMap((a) => [0, 1, 2, 3].map((f) => ({ path: `w${a}-${f}`, angle: a, anim: 'Walking', frame: f, frames: 4, duration: 2 })));
    const asset = { sprites: [{ path: 'base' }, ...views, ...walk] };
    const e = { sprite: 'base', autoAngle: true, rotation: 100 };
    const check = (got, want) => { if (got !== want) throw new Error(got + ' au lieu de ' + want); };
    check(spriteFor(e, asset), 'v90');
    check(spriteFor({ ...e, rotation: -100 }, asset), 'v270');          // -100° = 260°
    check(spriteFor({ ...e, autoAngle: false }, asset), 'base');
    check(spriteFor({ ...e, rotation: 80, animation: 'Walking', animTime: 1.0 }, asset), 'w90-2');   // 1 s / 2 s = 1/2 -> image 2/4
    check(spriteFor({ ...e, rotation: 10, animation: 'Walking', animTime: 2.4 }, asset), 'w0-1');    // boucle : 0,4 s -> 0,2 -> image 1/4
    check(spriteFor({ ...e, rotation: 85 }, { sprites: [{ path: 'base' }, ...walk] }), 'w90-0');      // que des vues animées
    console.log('ok');
    """
    out = subprocess.run(["node", "--input-type=module", "-e", script], cwd=WEB, capture_output=True, text=True)
    assert out.stdout.strip() == "ok", out.stderr


def test_files_revalidated(tmp_path: Path):
    seed_demo(tmp_path)
    client = TestClient(create_app(tmp_path))
    path = client.get("/api/assets/elena").json()["sprites"][0]["path"]
    r = client.get(f"/files/{path}")
    assert r.headers["cache-control"] == "no-cache"
    assert client.get(f"/files/{path}", headers={"If-None-Match": r.headers["etag"]}).status_code == 304


def test_realistic_placeholder(tmp_path: Path):
    """Finition réaliste (aperçu local) : PNG détouré renvoyé, première vue = référence de la série."""
    seed_demo(tmp_path)
    client = TestClient(create_app(tmp_path))
    img = Image.new("RGBA", (120, 240), (0, 0, 0, 0))
    ImageDraw.Draw(img).rectangle([30, 20, 90, 230], fill=(120, 80, 160, 255))
    buf = io.BytesIO()
    img.save(buf, "PNG")
    assert client.post("/api/assets/elena/realistic", content=b"x").status_code == 400
    r = client.post("/api/assets/elena/realistic", content=buf.getvalue())
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    token = r.headers["x-anchor"]
    out = Image.open(io.BytesIO(r.content))
    assert out.mode == "RGBA" and out.getextrema()[3][0] == 0
    r2 = client.post(f"/api/assets/elena/realistic?anchor={token}", content=buf.getvalue())
    assert r2.status_code == 200 and "x-anchor" not in r2.headers


def test_sprite_upload_no_crop(tmp_path: Path):
    """Planches : le cadrage commun est fait côté éditeur, le serveur garde l'image telle quelle."""
    seed_demo(tmp_path)
    client = TestClient(create_app(tmp_path))
    img = Image.new("RGBA", (48, 48), (0, 0, 0, 0))
    ImageDraw.Draw(img).rectangle([10, 20, 30, 47], fill=(90, 60, 160, 255))
    buf = io.BytesIO()
    img.save(buf, "PNG")
    q = "keep=true&crop=false&source=planche&angle=270&style=pixel&anim=Marche&frame=1&frames=4&duration=0.6"
    s = client.post(f"/api/assets/elena/sprites/upload?{q}", content=buf.getvalue()).json()["sprite"]
    assert s["source"] == "planche" and s["angle"] == 270 and s["style"] == "pixel" and s["duration"] == 0.6
    assert Image.open(io.BytesIO(client.get(f"/files/{s['path']}").content)).size == (48, 48)


def test_makehuman_build_face_targets(tmp_path: Path):
    """Les cibles du visage sont téléchargées et lues ; les autres dossiers sont ignorés."""
    from argla.makehuman import FACE, build, file_list

    files = file_list()
    assert any(f.endswith("targets/nose/nose-hump-incr.target") for f in files)
    assert sum(len(v) for v in FACE.values()) == len([f for f in files if "/targets/" in f and "macrodetails" not in f])
    (tmp_path / "3dobjs").mkdir()
    (tmp_path / "3dobjs/base.obj").write_text("v 0 0 0\nv 1 0 0\nv 0 1 0\ng body\nf 1 2 3\n", "utf-8")
    (tmp_path / "rigs").mkdir()
    (tmp_path / "rigs/default.mhskel").write_text('{"bones": {}}', "utf-8")
    (tmp_path / "rigs/default_weights.mhw").write_text('{"weights": {}}', "utf-8")
    for folder, name in (("macrodetails", "asian-female-young"), ("nose", "nose-hump-incr"), ("armslegs", "ignored")):
        (tmp_path / "targets" / folder).mkdir(parents=True)
        (tmp_path / "targets" / folder / f"{name}.target").write_text("# x\n1 0.1 0.2 0.3\n", "utf-8")
    data = json.loads(build(tmp_path).read_text("utf-8"))
    assert set(data["targets"]) == {"asian-female-young", "nose-hump-incr"}
    assert data["targets"]["nose-hump-incr"] == {"i": [1], "d": [0.1, 0.2, 0.3]}


def test_makehuman_clothing_parse(tmp_path: Path):
    """Vêtement MakeHuman : ajustement sur 3 sommets, métadonnées après « verts », peau cachée, UV par coin."""
    from argla.makehuman import _ranges, _read_clothing

    assert _ranges("3 5 - 7 10") == [3, 5, 6, 7, 10]
    d = tmp_path / "clothes" / "tee"
    d.mkdir(parents=True)
    (d / "tee.mhclo").write_text(
        "# x\nname tee\nobj_file tee.obj\nx_scale 1 2 1.5\ny_scale 3 4 2.0\nz_scale 5 6 1.0\nz_depth 40\nverts 0\n"
        "material tee.mhmat\n10 11 12 0.5 0.25 0.25 0.01 0.02 0.03\n7\n9 8 7 1 0 0 0 0 0\ndelete_verts\n1 3 - 5\n", "utf-8")
    (d / "tee.obj").write_text("v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nvt 0.5 0.5\nf 1/1 2/2 3/3\nf 1/4 3/3 2/2\n", "utf-8")
    (d / "tee.mhmat").write_text("diffuseTexture tee_diffuse.png\nnormalmapTexture missing.png\n", "utf-8")
    (d / "tee_diffuse.png").write_bytes(b"x")
    c = _read_clothing(d)
    assert c["refs"] == [10, 11, 12, 7, 7, 7, 9, 8, 7]
    assert c["w"][:3] == [0.5, 0.25, 0.25] and c["d"][3:6] == [0.0, 0.0, 0.0]
    assert c["scale"] == {"x": [1, 2, 1.5], "y": [3, 4, 2.0], "z": [5, 6, 1.0]} and c["zDepth"] == 40
    assert c["delete"] == [1, 3, 4, 5]
    assert c["corners"] == [0, 1, 2, 0] and c["triangles"] == [0, 1, 2, 3, 2, 1]  # sommet 1 : deux UV -> deux coins
    assert c["textures"] == {"diffuse": "clothes/tee/tee_diffuse.png"}


def test_makehuman_bake_clothes_keeps_fabric_matching_background(tmp_path: Path):
    """Étoffe de la couleur du fond : le patron UV la protège ; seul le fond est rempli."""
    from argla.makehuman import _bake_clothes

    d = tmp_path / "clothes" / "tee"
    d.mkdir(parents=True)
    img = Image.new("RGB", (64, 64), (200, 200, 200))  # fond gris = étoffe grise
    ImageDraw.Draw(img).rectangle((40, 0, 63, 63), fill=(20, 40, 200))  # pièce bleue hors patron
    img.save(d / "tee_diffuse.src.png")
    # patron : moitié gauche de l'image (u 0..0.5)
    c = {"textures": {"diffuse": "clothes/tee/tee_diffuse.png"},
         "uv": [0, 0, 0.5, 0, 0.5, 1, 0, 1], "triangles": [0, 1, 2, 0, 2, 3]}
    _bake_clothes(tmp_path, {"tee": c})
    out = Image.open(d / "tee_diffuse.png").convert("RGB")
    assert out.getpixel((10, 32)) == (200, 200, 200)  # étoffe gardée
    assert out.getpixel((60, 32)) != (20, 40, 200)  # fond rempli par la couleur du patron


def test_renpy_export_script(tmp_path: Path):
    """Export Ren'Py : images, personnages placés, répliques échappées, narrateur."""
    import base64

    from argla.server import RenpyIn, renpy_zip

    (tmp_path / "sprites").mkdir()
    Image.new("RGBA", (40, 100), (200, 0, 0, 255)).save(tmp_path / "sprites" / "elena.png")
    bg = io.BytesIO()
    Image.new("RGB", (30, 20), (0, 0, 90)).save(bg, "PNG")
    body = RenpyIn(
        background="data:image/png;base64," + base64.b64encode(bg.getvalue()).decode(),
        characters=[{"key": "k1", "name": "Éléna", "sprite": "sprites/elena.png", "x": 0.3, "y": 0.9, "h": 0.5, "flip": True}],
        lines=[{"who": "k1", "text": 'Il dit "oui" [ici] {b}'}, {"who": None, "text": "Narration."}],
    )
    z = zipfile.ZipFile(io.BytesIO(renpy_zip({"name": "Test"}, body, tmp_path)))
    assert {"game/script.rpy", "game/images/argla_bg.png", "game/images/elena.png"} <= set(z.namelist())
    script = z.read("game/script.rpy").decode()
    assert 'define elena_c = Character("Éléna")' in script
    assert "show elena at Transform(xpos=0.3000, ypos=0.9000" in script and "xzoom=-(0.5000 * config.screen_height / 100)" in script
    assert 'elena_c "Il dit \\"oui\\" [[ici] {{b}"' in script
    assert '    "Narration."' in script and "scene bg argla" in script
    try:
        renpy_zip({"name": "x"}, RenpyIn(characters=[{"key": "k", "name": "n", "sprite": "../secret.png", "x": 0, "y": 0, "h": 1}]), tmp_path)
        raise AssertionError("chemin hors des données accepté")
    except ValueError:
        pass


def test_library_import_and_validation(tmp_path: Path):
    """Bibliothèque : ajout, liste, refus des formats faux, suppression, pages servies."""
    client = TestClient(create_app(tmp_path))
    png = io.BytesIO()
    Image.new("RGB", (8, 8), (10, 200, 30)).save(png, "PNG")
    item = client.post("/api/library/patterns?name=Écossais vert&ext=.png", content=png.getvalue()).json()
    assert item["id"] == "ecossais-vert" and item["file"] == "library/patterns/ecossais-vert.png"
    assert client.get(f"/files/{item['file']}").status_code == 200
    assert [i["id"] for i in client.get("/api/library/patterns").json()] == ["ecossais-vert"]
    # même nom : identifiant distinct
    assert client.post("/api/library/patterns?name=Écossais vert&ext=.png", content=png.getvalue()).json()["id"] == "ecossais-vert-2"
    # contenu qui ne correspond pas à l'extension, extension refusée, bibliothèque inconnue
    assert client.post("/api/library/patterns?name=x&ext=.png", content=b"pas une image").status_code == 400
    assert client.post("/api/library/patterns?name=x&ext=.glb", content=b"glTF....").status_code == 400
    assert client.get("/api/library/secrets").status_code == 404
    # forme MakeHuman : une ligne « indice dx dy dz » par sommet
    ok = client.post("/api/library/targets?name=Nez fort&ext=.target", content=b"# commentaire\n12 0.1 0 -0.02\n13 0.05 0 0\n")
    assert ok.status_code == 200
    assert client.post("/api/library/targets?name=y&ext=.target", content=b"12 0.1 abc 0\n").status_code == 400
    assert client.post("/api/library/postures?name=p&ext=.json", content=b"{pas du json").status_code == 400
    assert client.post("/api/library/postures?name=Fier&ext=.json", content=json.dumps({"q": {}}).encode()).status_code == 200
    assert client.delete("/api/library/patterns/ecossais-vert").json() == {"ok": True}
    assert not (tmp_path / "library" / "patterns" / "ecossais-vert.png").exists()
    assert client.delete("/api/library/patterns/ecossais-vert").status_code == 404
    for page in ("/creer", "/poses", "/aide"):
        assert client.get(page).status_code == 200


def test_analyze_character_sanitizes_ai_answer(tmp_path: Path):
    """La réponse d'une IA est bornée et filtrée ; sans fournisseur de vision : erreur claire."""
    out = imagegen.sanitize_traits({
        "gender": 3, "age": 12, "height": "1.8", "hair": "#FF00AA", "eyes": "vert", "hairLength": "court",
        "top": {"type": "veste", "color": "#112233", "pattern": "tartan", "script": "x"},
        "accessories": ["bandeau", "rm -rf", "cape"], "name": "Quelqu'un",
    })
    assert out == {"gender": 1.0, "age": 25.0, "height": 1.8, "hair": "#ff00aa", "hairLength": "court",
                   "top": {"type": "veste", "color": "#112233"}, "accessories": ["bandeau", "cape"]}
    client = TestClient(create_app(tmp_path))
    png = io.BytesIO()
    Image.new("RGB", (8, 8)).save(png, "PNG")
    r = client.post("/api/analyze-character", content=png.getvalue())
    assert r.status_code == 400 and "pipette" in r.json()["detail"]
    assert client.post("/api/analyze-character", content=b"texte").status_code == 400


def test_physics_bake_writes_keys():
    """Chute, rebond, explosion et obstacle fixe : la simulation pose des clés plausibles."""
    script = """
    import { simulate, bake, newForce } from './engine/physics.js';
    const scene = { entities: [
      { key: 'chute', x: 0, z: 5, height: 1.7, lift: 3, rotation: 0, physics: { mode: 'dynamique', mass: 70, bounce: 0.3 } },
      { key: 'mur', x: 2, z: 5, height: 3, lift: 0, physics: { mode: 'fixe' } },
      { key: 'balle', x: 0.5, z: 8, height: 0.3, lift: 0, rotation: 0, physics: { mode: 'dynamique', mass: 1, vx: 6 } },
      { key: 'decor', x: -3, z: 5, height: 1 },
    ], forces: { items: [ newForce('explosion', { x: -1, z: 5 }, 2) ] } };
    const res = simulate(scene, { from: 0, to: 4 });
    if (Object.keys(res).sort().join() !== 'balle,chute') throw new Error('corps : ' + Object.keys(res));
    const chute = res.chute;
    const atOne = chute.find((k) => k.t >= 1);
    if (!(atOne.lift < 0.5)) throw new Error('pas tombé : ' + atOne.lift);
    if (chute.some((k) => k.lift < -1e-6)) throw new Error('sous le sol');
    const after = chute.find((k) => k.t >= 2.3);
    if (!(after.x > 0.2 && after.lift > 0)) throw new Error('explosion sans effet : ' + JSON.stringify(after));
    // la balle lancée vers le mur (x = 2) ne le traverse pas
    if (res.balle.some((k) => k.x > 2 - 0.66 + 0.05 && Math.abs(k.z - 5) < 0.7)) throw new Error('mur traversé');
    const n = bake(scene, { from: 0, to: 4 });
    if (n !== 2 || !scene.entities[0].keys.length || scene.entities[3].keys) throw new Error('cuisson');
    console.log('ok');
    """
    out = subprocess.run(["node", "--input-type=module", "-e", script], cwd=WEB, capture_output=True, text=True)
    assert out.stdout.strip() == "ok", out.stderr + out.stdout
