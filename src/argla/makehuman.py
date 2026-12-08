"""Corps humain réaliste : ressources MakeHuman (licence CC0, makehumancommunity/makehuman).

`argla makehuman` télécharge une sélection de fichiers (adultes seulement) dans
data/vendor/makehuman/, puis les convertit en un seul fichier compact `mh.json` lu par le
navigateur : maillage, groupes d'articulations, formes (« targets ») et poids de peau.
"""

from __future__ import annotations

import io
import json
import re
import zipfile
from pathlib import Path

import httpx

RAW = "https://raw.githubusercontent.com/makehumancommunity/makehuman/master/"
DATA = "makehuman/data/"
ORIGINS = ("african", "asian", "caucasian")
GENDERS = ("female", "male")
AGES = ("young", "old")
LEVELS = ("min", "average", "max")

# cibles du visage (dossier -> noms), lues par les curseurs « Visage » de realhuman.js
_LR = ("l", "r")
FACE = {
    "head": ["head-oval", "head-round", "head-square", "head-triangular",
             "head-fat-decr", "head-fat-incr", "head-scale-horiz-decr", "head-scale-horiz-incr"],
    "nose": ["nose-scale-horiz-decr", "nose-scale-horiz-incr", "nose-scale-vert-decr", "nose-scale-vert-incr",
             "nose-hump-decr", "nose-hump-incr", "nose-point-down", "nose-point-up"],
    "eyes": [f"{s}-eye-{x}" for s in _LR for x in ("scale-decr", "scale-incr", "height2-decr", "height2-incr")],
    "eyebrows": ["eyebrows-trans-down", "eyebrows-trans-up", "eyebrows-angle-down", "eyebrows-angle-up"],
    "mouth": ["mouth-scale-horiz-decr", "mouth-scale-horiz-incr", "mouth-upperlip-volume-decr", "mouth-upperlip-volume-incr",
              "mouth-lowerlip-volume-decr", "mouth-lowerlip-volume-incr", "mouth-angles-down", "mouth-angles-up"],
    "chin": ["chin-width-decr", "chin-width-incr", "chin-height-decr", "chin-height-incr", "chin-prominent-decr", "chin-prominent-incr"],
    "cheek": [f"{s}-cheek-bones-{x}" for s in _LR for x in ("decr", "incr")],
    "ears": [f"{s}-ear-scale-{x}" for s in _LR for x in ("decr", "incr")],
}


def file_list() -> list[str]:
    files = ["LICENSE.md", "LICENSE.ASSETS.md", DATA + "3dobjs/base.obj", DATA + "rigs/default.mhskel", DATA + "rigs/default_weights.mhw"]
    for o in ORIGINS:
        for g in GENDERS:
            for a in AGES:
                files.append(f"{DATA}targets/macrodetails/{o}-{g}-{a}.target")
    for g in GENDERS:
        for a in AGES:
            for m in LEVELS:
                for w in LEVELS:
                    files.append(f"{DATA}targets/macrodetails/universal-{g}-{a}-{m}muscle-{w}weight.target")
    for folder, names in FACE.items():
        files.extend(f"{DATA}targets/{folder}/{n}.target" for n in names)
    return files


# Vêtements : pack « MakeHuman system assets » (CC0). Le zip fait 267 Mo ; on n'en lit que les
# fichiers utiles grâce aux requêtes partielles (HTTP Range), sans le télécharger entier.
SYSTEM_ZIP = "https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip"
CLOTHES = (
    "female_casualsuit01", "female_casualsuit02", "female_elegantsuit01", "female_sportsuit01",
    "male_casualsuit01", "male_casualsuit02", "male_casualsuit03", "male_casualsuit04", "male_casualsuit05",
    "male_casualsuit06", "male_elegantsuit01", "male_worksuit01",
    "shoes01", "shoes02", "shoes03", "shoes04", "shoes05", "shoes06",
)
TEXTURE_SIZE = 1024


class _RemoteFile(io.RawIOBase):
    """Fichier distant lu par morceaux (HTTP Range), pour zipfile."""

    def __init__(self, url: str, http: httpx.Client):
        self.url, self.http, self.pos = url, http, 0
        self.size = int(http.head(url).headers["content-length"])

    def seekable(self) -> bool:
        return True

    def readable(self) -> bool:
        return True

    def seek(self, off: int, whence: int = 0) -> int:
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off
        return self.pos

    def tell(self) -> int:
        return self.pos

    def readinto(self, b) -> int:
        n = min(len(b), self.size - self.pos)
        if n <= 0:
            return 0
        r = self.http.get(self.url, headers={"Range": f"bytes={self.pos}-{self.pos + n - 1}"})
        r.raise_for_status()
        data = r.content[:n]
        b[: len(data)] = data
        self.pos += len(data)
        return len(data)


def _system_target(parts: list[str]) -> tuple[str, str] | None:
    """Fichier du pack système à garder -> (dossier local, nom), ou None."""
    name = parts[-1]
    if name.endswith(".thumb") or len(parts) < 3:
        return None
    for cat in ("clothes", "hair", "eyebrows", "eyelashes", "eyes", "skins"):
        if cat in parts and len(parts) > parts.index(cat) + 2:
            item = parts[parts.index(cat) + 1]
            break
    else:
        return None
    keep_mesh = name.endswith((".obj", ".mhclo", ".mhmat"))
    if cat == "clothes":
        ok = item in CLOTHES and (keep_mesh or name.endswith(("_diffuse.png", "_normal.png")))
    elif cat == "skins":
        ok = item not in ("toon01",) and "special_suit" not in item and (name.endswith(".mhmat") or name.endswith(".png"))
    elif cat == "eyes":
        ok = (item == "high-poly" and keep_mesh) or (item == "materials" and name.endswith((".png", ".mhmat")))
    else:  # hair, eyebrows, eyelashes
        ok = keep_mesh or name.endswith(".png")
    return (f"{cat}/{item}", name) if ok else None


def download_system(root: Path, progress=print) -> None:
    """Extrait du pack système (CC0) les vêtements, coiffures, peaux, sourcils, cils et yeux.
    Les textures sont réduites (1024 px ; peaux 2048 px en JPEG) ; on ne lit que ces fichiers.
    Les couleurs des vêtements sont gardées telles quelles (`*_diffuse.src.png`) : `build` en tire
    la texture finale (fond rempli d'après le patron, logos retirés)."""
    marker = root / "system2.done"
    if marker.exists():
        return
    with httpx.Client(timeout=120, follow_redirects=True) as http:
        z = zipfile.ZipFile(io.BufferedReader(_RemoteFile(SYSTEM_ZIP, http), 1 << 20))
        items = [(t, info) for info in z.infolist() if not info.is_dir() and (t := _system_target(info.filename.split("/")))]
        for k, ((folder, fname), info) in enumerate(items, 1):
            skin = folder.startswith("skins/") and fname.endswith(".png")
            if folder.startswith("clothes/") and fname.endswith("_diffuse.png"):
                fname = fname[:-4] + ".src.png"
            dest = root / folder / (fname[:-4] + ".jpg" if skin else fname)
            if dest.exists() and dest.stat().st_size > 0:
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            data = z.read(info)
            if skin:
                data = _shrink_jpeg(data, 2048)
            elif fname.endswith(".png"):
                data = _shrink_png(data)
            dest.write_bytes(data)
            progress(f"[{k}/{len(items)}] {folder}/{dest.name} ({info.compress_size // 1024} Ko)")
    marker.write_text("ok", "utf-8")


download_clothes = download_system  # ancien nom


# logos imprimés sur certaines textures de vêtements : (fichier, boîte du logo, décalage de la
# pièce de tissu uni recopiée dessus), en fraction de la taille de l'image
_ROUND_LOGO = [((0.693, 0.140, 0.887, 0.320), (-0.168, 0.0))]
LOGOS = {
    "female_casualsuit01_diffuse.png": _ROUND_LOGO,
    "female_casualsuit02_diffuse.png": _ROUND_LOGO,
    "male_casualsuit02_diffuse.png": [((0.485, 0.088, 0.632, 0.242), (0.0, 0.14))],
    "male_casualsuit04_diffuse.png": [((0.485, 0.090, 0.632, 0.240), (0.0, 0.13))],
    "male_casualsuit06_diffuse.png": [((0.445, 0.125, 0.625, 0.205), (0.0, 0.09)),
                                      ((0.195, 0.115, 0.295, 0.160), (0.0, 0.06)),
                                      ((0.733, 0.148, 0.752, 0.178), (0.0, 0.04))],
}


def _remove_logo(name: str, data: bytes) -> bytes:
    """Recouvre chaque logo par un morceau voisin du même tissu, fondu sur les bords."""
    if name not in LOGOS:
        return data
    from PIL import Image, ImageDraw, ImageFilter

    img = Image.open(io.BytesIO(data))
    w, h = img.size
    for (x0, y0, x1, y1), (dx, dy) in LOGOS[name]:
        box = (int(x0 * w), int(y0 * h), int(x1 * w), int(y1 * h))
        src = img.crop((box[0] + int(dx * w), box[1] + int(dy * h), box[2] + int(dx * w), box[3] + int(dy * h)))
        mask = Image.new("L", src.size, 0)
        pad = max(2, min(src.size) // 40)
        ImageDraw.Draw(mask).rectangle((pad, pad, src.size[0] - pad, src.size[1] - pad), fill=255)
        img.paste(src, box[:2], mask.filter(ImageFilter.GaussianBlur(pad / 2)))
    out = io.BytesIO()
    img.save(out, "PNG", optimize=True)
    return out.getvalue()


def _shrink_jpeg(data: bytes, size: int) -> bytes:
    from PIL import Image

    img = Image.open(io.BytesIO(data)).convert("RGB")
    if max(img.size) > size:
        img.thumbnail((size, size), Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, "JPEG", quality=90)
    return out.getvalue()


def _uv_mask(size: tuple[int, int], uv: list[float], triangles: list[int]):
    """Pixels de la texture couverts par le patron (triangles UV) du vêtement."""
    from PIL import Image, ImageDraw

    w, h = size
    mask = Image.new("L", size, 0)
    draw = ImageDraw.Draw(mask)
    for k in range(0, len(triangles), 3):
        draw.polygon([(uv[2 * i] * w, (1 - uv[2 * i + 1]) * h) for i in triangles[k:k + 3]], fill=255)
    return mask


def _bleed(img, mask):
    """Remplit le fond de la texture (hors du patron `mask`) avec la couleur des pièces voisines,
    pour qu'aucun gris de fond ne déborde sur les bords du vêtement (filtrage, mipmaps)."""
    from PIL import Image, ImageFilter

    rgba = img.convert("RGBA")
    alpha = rgba.getchannel("A")
    mask = mask.filter(ImageFilter.MinFilter(3))  # le liseré anti-crénelé des pièces part aussi
    work = rgba.copy()
    work.putalpha(mask)
    levels = [work]
    while min(levels[-1].size) > 1:
        w, h = levels[-1].size
        levels.append(levels[-1].resize((max(1, w // 2), max(1, h // 2)), Image.BOX))  # moyenne pondérée par l'alpha
    filled = levels[-1]
    for lvl in reversed(levels[:-1]):
        up = filled.resize(lvl.size, Image.BILINEAR)
        up.putalpha(255)
        filled = Image.alpha_composite(up, lvl)
    filled.putalpha(alpha)
    return filled if img.mode == "RGBA" else filled.convert("RGB")


def _shrink_png(data: bytes) -> bytes:
    from PIL import Image

    img = Image.open(io.BytesIO(data))
    if max(img.size) > TEXTURE_SIZE:
        img.thumbnail((TEXTURE_SIZE, TEXTURE_SIZE), Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, "PNG", optimize=True)
    return out.getvalue()


def _bake_clothes(root: Path, clothes: dict) -> None:
    """Texture finale de chaque vêtement, tirée de l'original `*_diffuse.src.png` : fond rempli
    d'après le patron UV (une étoffe de la couleur du fond n'est plus prise pour du fond), logos
    retirés. Refait à chaque `build`, toujours depuis l'original."""
    from PIL import Image

    for c in clothes.values():
        rel = c["textures"].get("diffuse")
        src = root / (rel[:-4] + ".src.png") if rel else None
        if not src or not src.exists():
            continue
        img = Image.open(src)
        img.load()
        img = _bleed(img, _uv_mask(img.size, c["uv"], c["triangles"]))
        out = io.BytesIO()
        img.save(out, "PNG", optimize=True)
        (root / rel).write_bytes(_remove_logo(Path(rel).name, out.getvalue()))


def download(root: Path, progress=print) -> None:
    root.mkdir(parents=True, exist_ok=True)
    files = file_list()
    with httpx.Client(timeout=60, follow_redirects=True) as http:
        for i, rel in enumerate(files, 1):
            dest = root / rel.replace(DATA, "")
            if dest.exists() and dest.stat().st_size > 0:
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            r = http.get(RAW + rel)
            r.raise_for_status()
            dest.write_bytes(r.content)
            progress(f"[{i}/{len(files)}] {rel} ({len(r.content) // 1024} Ko)")


def _read_target(path: Path) -> tuple[list[int], list[float]]:
    idx, d = [], []
    for line in path.read_text("utf-8", errors="ignore").splitlines():
        p = line.split()
        if len(p) == 4 and not line.startswith("#"):
            idx.append(int(p[0]))
            d.extend(round(float(v), 4) for v in p[1:])
    return idx, d


def _ranges(text: str) -> list[int]:
    """« 1 4 - 7 9 » -> [1, 4, 5, 6, 7, 9]."""
    toks, out, k = text.split(), [], 0
    while k < len(toks):
        if k + 2 < len(toks) and toks[k + 1] == "-":
            out.extend(range(int(toks[k]), int(toks[k + 2]) + 1))
            k += 3
        else:
            out.append(int(toks[k]))
            k += 1
    return out


def _read_clothing(folder: Path) -> dict | None:
    """Un vêtement MakeHuman : chaque sommet est placé sur 3 sommets du corps (poids + décalage),
    les coins des faces portent les coordonnées de texture, `delete` liste la peau recouverte."""
    clo = next(folder.glob("*.mhclo"), None)
    if not clo:
        return None
    info, tags, refs, ws, ds, delete = {}, [], [], [], [], []
    lines = clo.read_text("utf-8", errors="ignore").splitlines()
    mode = None
    for line in lines:
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        p = s.split()
        if p[0] == "verts":
            mode = "verts"
            continue
        if p[0] == "delete_verts":
            mode = "delete"
            continue
        if mode == "verts" and p[0].lstrip("-").isdigit():
            if len(p) == 1:
                refs.extend((int(p[0]),) * 3); ws.extend((1.0, 0.0, 0.0)); ds.extend((0.0, 0.0, 0.0))
            else:
                refs.extend(int(v) for v in p[:3]); ws.extend(float(v) for v in p[3:6]); ds.extend(float(v) for v in p[6:9])
            continue
        if mode == "delete" and p[0].isdigit():
            delete.extend(_ranges(s))
            continue
        # métadonnées (elles peuvent suivre « verts 0 » : le mode en cours reste actif)
        if p[0] == "tag":
            tags.append(" ".join(p[1:]).lower())
        elif p[0] in ("x_scale", "y_scale", "z_scale"):
            info[p[0][0]] = [int(p[1]), int(p[2]), float(p[3])]
        elif p[0] in ("name", "obj_file", "material", "z_depth"):
            info[p[0]] = p[1]
    uvs, corners, cuv, tris, seen = [], [], [], [], {}
    for line in (folder / info["obj_file"]).read_text("utf-8", errors="ignore").splitlines():
        if line.startswith("vt "):
            uvs.append([float(v) for v in line.split()[1:3]])
        elif line.startswith("f "):
            ids = []
            for tok in line.split()[1:]:
                v, vt = (tok.split("/") + [""])[:2]
                key = (int(v) - 1, int(vt) - 1 if vt else -1)
                if key not in seen:
                    seen[key] = len(corners)
                    corners.append(key[0])
                    cuv.extend([round(x, 5) for x in uvs[key[1]]] if key[1] >= 0 else [0.0, 0.0])
                ids.append(seen[key])
            for k in range(1, len(ids) - 1):
                tris.extend((ids[0], ids[k], ids[k + 1]))
    textures = {}
    mat = folder / info.get("material", "")
    if mat.is_file():
        for line in mat.read_text("utf-8", errors="ignore").splitlines():
            p = line.split()
            if len(p) == 2 and p[0] in ("diffuseTexture", "normalmapTexture") and (
                    (folder / p[1]).exists() or (folder / (p[1][:-4] + ".src.png")).exists()):
                textures["diffuse" if p[0] == "diffuseTexture" else "normal"] = f"{folder.parent.name}/{folder.name}/{p[1]}"
    return {
        "tags": tags, "zDepth": int(info.get("z_depth", 50)), "scale": {k: info[k] for k in "xyz" if k in info},
        "refs": refs, "w": [round(v, 5) for v in ws], "d": [round(v, 5) for v in ds],
        "corners": corners, "uv": cuv, "triangles": tris, "delete": delete, "textures": textures,
    }


def _read_folder(folder: Path) -> dict:
    return {d.name: c for d in sorted(folder.glob("*")) if d.is_dir() and (c := _read_clothing(d))}


def build(root: Path) -> Path:
    """Convertit les fichiers téléchargés en mh.json."""
    verts, faces, groups, uvgroups, uvs = [], [], {}, {}, []
    group = "body"
    for line in (root / "3dobjs/base.obj").read_text("utf-8", errors="ignore").splitlines():
        if line.startswith("v "):
            verts.extend(round(float(v), 5) for v in line.split()[1:4])
        elif line.startswith("vt "):
            uvs.append([round(float(v), 5) for v in line.split()[1:3]])
        elif line.startswith("g "):
            group = line[2:].strip()
        elif line.startswith("f "):
            toks = line.split()[1:]
            groups.setdefault(group, []).append([int(t.split("/")[0]) - 1 for t in toks])
            uvgroups.setdefault(group, []).append([int(t.split("/")[1]) - 1 if "/" in t and t.split("/")[1] else -1 for t in toks])
    def triangulate(fs):
        out = []
        for f in fs:
            for k in range(1, len(f) - 1):
                out.extend((f[0], f[k], f[k + 1]))
        return out

    body = [f for g, fs in groups.items() if not g.startswith(("helper", "joint")) for f in fs]
    tris = triangulate(body)
    # coordonnées de texture du corps (pour les peaux) : un coin par paire (sommet, uv), triangles
    # dans le même ordre que `tris`
    body_uv = triangulate([f for g, fs in uvgroups.items() if not g.startswith(("helper", "joint")) for f in fs])
    seen, corners, cuv, ctris = {}, [], [], []
    for v, vt in zip(tris, body_uv):
        key = (v, vt)
        if key not in seen:
            seen[key] = len(corners)
            corners.append(v)
            cuv.extend(uvs[vt] if vt >= 0 else [0.0, 0.0])
        ctris.append(seen[key])
    # coques d'aide de MakeHuman, prévues pour ajuster cheveux et vêtements (elles suivent les formes)
    keep = {"hair": ["helper-hair"], "skirt": ["helper-skirt"], "tights": ["helper-tights"],
            "eyeL": ["helper-l-eye"], "eyeR": ["helper-r-eye"],
            "lashes": [g for g in groups if "eyelashes" in g], "teeth": ["helper-upper-teeth", "helper-lower-teeth"]}
    helpers = {k: triangulate([f for g in gs for f in groups.get(g, [])]) for k, gs in keep.items()}
    joints = {}
    for g, fs in groups.items():
        if g.startswith("joint-"):
            joints[g[6:]] = sorted({i for f in fs for i in f})
    skel = json.loads((root / "rigs/default.mhskel").read_text("utf-8"))
    weights = json.loads((root / "rigs/default_weights.mhw").read_text("utf-8"))["weights"]
    targets = {}
    wanted = {"macrodetails"} | set(FACE)
    for t in sorted((root / "targets").glob("*/*.target")):
        if t.parent.name in wanted:
            targets[t.stem] = _read_target(t)
    used = sorted(set(tris))
    clothes = _read_folder(root / "clothes")
    _bake_clothes(root, clothes)
    out = {
        "license": "MakeHuman assets, CC0 1.0 (makehumancommunity/makehuman)",
        "vertices": verts, "triangles": tris, "helpers": helpers, "joints": joints,
        "bones": {name: {"head": b["head"], "tail": b["tail"], "parent": b.get("parent")} for name, b in skel["bones"].items()},
        "weights": {name: [[int(i), round(float(w), 4)] for i, w in ws] for name, ws in weights.items()},
        "targets": {k: {"i": v[0], "d": v[1]} for k, v in targets.items()},
        "vertexCount": len(verts) // 3, "usedVertices": len(used),
        "bodyUV": {"corners": corners, "uv": cuv, "triangles": ctris},
        "clothes": clothes,
        "hair": _read_folder(root / "hair"),
        "brows": _read_folder(root / "eyebrows"),
        "lashes": _read_folder(root / "eyelashes"),
        "eyes": {"mesh": _read_clothing(root / "eyes/high-poly") if (root / "eyes/high-poly").is_dir() else None,
                 "textures": {f.stem.replace("_eye", ""): f"eyes/materials/{f.name}" for f in sorted((root / "eyes/materials").glob("*_eye.png"))}},
        "skins": {d.name: f"skins/{d.name}/{j.name}" for d in sorted((root / "skins").glob("*")) for j in d.glob("*.jpg")},
    }
    dest = root / "mh.json"
    dest.write_text(json.dumps(out, separators=(",", ":")), "utf-8")
    return dest
